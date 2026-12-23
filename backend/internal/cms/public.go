package cms

// The public website on goridex.in. The templates are built by website/ (see
// website/src/data/pages.js); this file only fills them with data.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"io/fs"
	"log/slog"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/lakhansoni126/ridex/backend/internal/httpx"
	"github.com/lakhansoni126/ridex/backend/internal/middleware"
)

const (
	siteURL = "https://goridex.in"
	siteCSP = "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
	// artVariants matches the covers drawn in website/src/components/PostList.astro.
	artVariants = 12
)

var publicHosts = map[string]bool{"goridex.in": true, "www.goridex.in": true}

// source is what the public pages read: *Store, or fixtures for `cms render`.
type source interface {
	PublishedPosts(ctx context.Context) ([]Post, error)
	PublishedPost(ctx context.Context, slug string) (Post, error)
	PageSEO(ctx context.Context, key string) (PageSEO, error)
	Robots(ctx context.Context) (Robots, error)
}

// ---- cache ----

const (
	cacheTTL     = 30 * time.Second // the importer is a separate process and cannot invalidate
	cacheTimeout = 5 * time.Second
)

type published struct {
	posts  []Post
	seo    map[string]PageSEO // by key in Pages
	robots Robots
}

// cache holds everything the public pages read, so visitors cost the API's small
// database pool at most one connection per refresh. Callers must not modify it.
type cache struct {
	src     source
	changes *atomic.Uint64 // moves on every write made by this process

	lock    chan struct{} // guards the fields below; a waiter can give up
	data    *published
	seen    uint64
	expires time.Time
}

func newCache(src source, changes *atomic.Uint64) *cache {
	return &cache{src: src, changes: changes, lock: make(chan struct{}, 1)}
}

func (c *cache) get(ctx context.Context) (*published, error) {
	ctx, cancel := context.WithTimeout(ctx, cacheTimeout)
	defer cancel()
	select {
	case c.lock <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-c.lock }()
	// Read before loading, so a write during the load is picked up next time.
	seen := c.changes.Load()
	if c.data != nil && seen == c.seen && time.Now().Before(c.expires) {
		return c.data, nil
	}
	// One visitor leaving must not fail the load the others are waiting for.
	load, stop := context.WithTimeout(context.WithoutCancel(ctx), cacheTimeout)
	defer stop()
	data := &published{seo: map[string]PageSEO{}}
	var err error
	if data.posts, err = c.src.PublishedPosts(load); err != nil {
		return nil, err
	}
	for _, p := range Pages {
		if data.seo[p.Key], err = c.src.PageSEO(load, p.Key); err != nil {
			return nil, err
		}
	}
	if data.robots, err = c.src.Robots(load); err != nil {
		return nil, err
	}
	c.data, c.seen, c.expires = data, seen, time.Now().Add(cacheTTL)
	return data, nil
}

func (c *cache) PublishedPosts(ctx context.Context) ([]Post, error) {
	d, err := c.get(ctx)
	if err != nil {
		return nil, err
	}
	return d.posts, nil
}

func (c *cache) PublishedPost(ctx context.Context, slug string) (Post, error) {
	d, err := c.get(ctx)
	if err != nil {
		return Post{}, err
	}
	for _, p := range d.posts {
		if p.Slug == slug {
			return p, nil
		}
	}
	return Post{}, httpx.NotFound("post not found")
}

func (c *cache) PageSEO(ctx context.Context, key string) (PageSEO, error) {
	d, err := c.get(ctx)
	if err != nil {
		return PageSEO{}, err
	}
	p, ok := d.seo[key]
	if !ok {
		return PageSEO{}, httpx.NotFound("unknown page")
	}
	return p, nil
}

func (c *cache) Robots(ctx context.Context) (Robots, error) {
	d, err := c.get(ctx)
	if err != nil {
		return Robots{}, err
	}
	return d.robots, nil
}

// ---- templates ----

type sitePage struct {
	Path        string            `json:"path"`
	Template    string            `json:"template"`
	Title       string            `json:"title"`
	Description string            `json:"description"`
	JSONLD      []json.RawMessage `json:"jsonLd"`
}

// manifest is cms/pages.json.
type manifest struct {
	Post     string              `json:"post"`
	NotFound string              `json:"notFound"`
	Pages    map[string]sitePage `json:"pages"`
}

type siteSet struct {
	manifest
	templates map[string]*template.Template // by file name
	notFound  []byte
}

type card struct {
	Slug, Title, Description, Tag, ReadingTime string
	Cover, CoverAlt                            string
	Date, DateLong, Updated, UpdatedLong       string
	No                                         string // number drawn on the cover
	Art                                        int    // 1..artVariants
}

type view struct {
	Title, Description, URL, Image, ImageAlt string
	DefaultImage, Noindex                    bool
	JSONLD                                   json.RawMessage
	Latest, Posts, Related                   []card
	Post                                     card
	Body                                     template.HTML
	TOC                                      []Heading
}

// loader keeps the last template set that loaded, and reloads when the folder changes.
type loader struct {
	dir  string
	mu   sync.Mutex
	seen string // signature of the last load attempt
	set  *siteSet
}

var errNoSite = httpx.E(http.StatusServiceUnavailable, "the website is not available yet")

// ponytail: stats the whole folder (about a dozen files) on every request; add a
// short interval if that ever shows up in a profile.
func (l *loader) get() (*siteSet, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	var sig strings.Builder
	err := filepath.WalkDir(l.dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		fmt.Fprintf(&sig, "%s %d %d\n", path, info.Size(), info.ModTime().UnixNano())
		return nil
	})
	if err != nil {
		sig.Reset()
		sig.WriteString(err.Error())
	}
	if s := sig.String(); s != l.seen {
		l.seen = s
		set, err := loadSite(l.dir)
		if err != nil {
			slog.Error("site templates not loaded, keeping the previous ones", "dir", l.dir, "err", err)
		} else {
			l.set = set
		}
	}
	if l.set == nil {
		return nil, errNoSite
	}
	return l.set, nil
}

// loadSite parses every template and runs each once with sample data, so a
// broken or half-uploaded set is refused as a whole.
func loadSite(dir string) (*siteSet, error) {
	read := func(name string) ([]byte, error) {
		if !filepath.IsLocal(filepath.FromSlash(name)) {
			return nil, fmt.Errorf("bad file name %q", name)
		}
		return os.ReadFile(filepath.Join(dir, filepath.FromSlash(name)))
	}
	raw, err := read("pages.json")
	if err != nil {
		return nil, err
	}
	set := &siteSet{templates: map[string]*template.Template{}}
	if err := json.Unmarshal(raw, &set.manifest); err != nil {
		return nil, fmt.Errorf("pages.json: %w", err)
	}
	if set.notFound, err = read(set.NotFound); err != nil {
		return nil, err
	}
	names := []string{set.Post}
	for _, p := range Pages {
		page, ok := set.Pages[p.Key]
		if !ok {
			return nil, fmt.Errorf("pages.json has no page %q", p.Key)
		}
		names = append(names, page.Template)
	}
	sample := card{Slug: "a", Title: "a", Cover: "/uploads/a.png", Updated: "2000-01-01", Art: 1}
	plain := sample
	plain.Cover = ""
	cards := []card{sample, plain}
	data := view{Noindex: true, DefaultImage: true, JSONLD: json.RawMessage(`{}`), Latest: cards, Posts: cards,
		Related: cards, Post: sample, TOC: []Heading{{Depth: 2, Text: "a", ID: "a"}}}
	for _, name := range names {
		src, err := read(name)
		if err != nil {
			return nil, err
		}
		if len(src) == 0 {
			return nil, fmt.Errorf("%s is empty", name)
		}
		t, err := template.New(name).Parse(string(src))
		if err != nil {
			return nil, err
		}
		if err := t.Execute(io.Discard, data); err != nil {
			return nil, err
		}
		set.templates[name] = t
	}
	return set, nil
}

// ---- data ----

func longDate(day string) string {
	t, err := time.Parse("2006-01-02", day)
	if err != nil {
		return day
	}
	return t.Format("2 January 2006")
}

// cards turns posts (newest first) into what the lists show.
func cards(posts []Post) []card {
	out := make([]card, len(posts))
	for i, p := range posts {
		no := p.Position
		if no == 0 {
			no = len(posts) - i
		}
		minutes := max(1, int(math.Round(float64(len(strings.Fields(p.Body)))/200)))
		out[i] = card{
			Slug: p.Slug, Title: p.Title, Description: p.Description, Tag: p.Tag,
			ReadingTime: fmt.Sprintf("%d min read", minutes),
			Cover:       p.Cover, CoverAlt: p.CoverAlt,
			Date: p.PublishedOn, DateLong: longDate(p.PublishedOn),
			Updated: p.UpdatedOn, UpdatedLong: longDate(p.UpdatedOn),
			No: fmt.Sprintf("%02d", no), Art: (no-1)%artVariants + 1,
		}
	}
	return out
}

// jsonLD wraps the nodes and the extra ones saved in the CMS in one graph.
func jsonLD(nodes []json.RawMessage, schema string) (json.RawMessage, error) {
	all := append([]json.RawMessage{}, nodes...)
	if schema != "" {
		var extra []json.RawMessage
		if err := json.Unmarshal([]byte(schema), &extra); err != nil {
			return nil, fmt.Errorf("stored schema: %w", err)
		}
		all = append(all, extra...)
	}
	if len(all) == 0 {
		return nil, nil
	}
	return json.Marshal(map[string]any{"@context": "https://schema.org", "@graph": all})
}

func baseView(path string) view {
	return view{
		URL: siteURL + path, Image: siteURL + "/og-image.png", DefaultImage: true,
		ImageAlt: "RIDEX logo: two roads crossing, on racing green",
	}
}

func postView(p Post) (view, error) {
	path := "/blog/" + p.Slug
	v := baseView(path)
	v.Title, v.Description, v.Noindex = postTitle(p.Title, p.SEOTitle), p.SEODescription, p.Noindex
	if v.Description == "" {
		v.Description = p.Description
	}
	if p.Cover != "" {
		v.Image, v.DefaultImage, v.ImageAlt = siteURL+p.Cover, false, p.CoverAlt
		if v.ImageAlt == "" {
			v.ImageAlt = v.Title
		}
	}
	author := map[string]any{"@type": "Organization", "name": "RIDEX", "url": siteURL + "/"}
	article := map[string]any{
		"@type": "Article", "headline": p.Title, "description": p.Description, "datePublished": p.PublishedOn,
		"mainEntityOfPage": v.URL, "image": v.Image, "author": author, "publisher": author,
	}
	if p.UpdatedOn != "" {
		article["dateModified"] = p.UpdatedOn
	}
	var items []map[string]any
	for i, c := range [][2]string{{"Home", "/"}, {"Blog", "/blog"}, {p.Title, path}} {
		items = append(items, map[string]any{"@type": "ListItem", "position": i + 1, "name": c[0], "item": siteURL + c[1]})
	}
	var nodes []json.RawMessage
	for _, n := range []any{article, map[string]any{"@type": "BreadcrumbList", "itemListElement": items}} {
		raw, err := json.Marshal(n)
		if err != nil {
			return v, err
		}
		nodes = append(nodes, raw)
	}
	var err error
	v.JSONLD, err = jsonLD(nodes, p.Schema)
	return v, err
}

// ---- routes ----

type site struct {
	src    source
	loader *loader
	media  string
}

func newSite(src source, siteDir, mediaDir string) *site {
	return &site{src: src, loader: &loader{dir: siteDir}, media: mediaDir}
}

func (s *site) routes() *gin.Engine {
	r := gin.New()
	_ = r.SetTrustedProxies([]string{"127.0.0.1", "::1", "172.16.0.0/12"})
	r.Use(middleware.RequestID(), middleware.Recovery(), middleware.Logger(), func(c *gin.Context) {
		h := c.Writer.Header()
		h.Set("Content-Security-Policy", siteCSP)
		h.Set("Strict-Transport-Security", "max-age=31536000")
		h.Set("X-Content-Type-Options", "nosniff")
		middleware.BodyLimit(0)(c)
	})
	r.NoRoute(s.notFound)
	get := func(path string, h gin.HandlerFunc) { r.Match([]string{http.MethodGet, http.MethodHead}, path, h) }
	fixed := func(path, key string) {
		get(path, func(c *gin.Context) { s.page(c, key) })
	}
	for _, p := range Pages {
		if !strings.HasPrefix(p.Path, "/features/") {
			fixed(p.Path, p.Key)
		}
	}
	get("/features/:slug", func(c *gin.Context) {
		key := "feature-" + c.Param("slug")
		if _, ok := pageByKey(key); !ok {
			s.notFound(c)
			return
		}
		s.page(c, key)
	})
	get("/blog/:slug", s.post)
	get("/robots.txt", s.robots)
	get("/sitemap.xml", s.sitemap)
	get("/uploads/:name", s.upload)
	return r
}

func (s *site) notFound(c *gin.Context) {
	set, err := s.loader.get()
	if err != nil {
		c.String(http.StatusNotFound, "not found")
		return
	}
	c.Data(http.StatusNotFound, "text/html; charset=utf-8", set.notFound)
}

// fail answers a missing thing with the 404 page and logs anything else.
func (s *site) fail(c *gin.Context, err error) {
	var he *httpx.Error
	if errors.As(err, &he) && he.Code == http.StatusNotFound {
		s.notFound(c)
		return
	}
	httpx.Fail(c, err)
}

func (s *site) render(c *gin.Context, set *siteSet, name string, v view) {
	var buf strings.Builder
	if err := set.templates[name].Execute(&buf, v); err != nil {
		s.fail(c, err)
		return
	}
	c.Header("Cache-Control", "no-cache")
	c.Data(http.StatusOK, "text/html; charset=utf-8", []byte(buf.String()))
}

// published returns the template set and the published posts.
func (s *site) published(c *gin.Context) (*siteSet, []Post, bool) {
	set, err := s.loader.get()
	if err != nil {
		s.fail(c, err)
		return nil, nil, false
	}
	posts, err := s.src.PublishedPosts(c.Request.Context())
	if err != nil {
		s.fail(c, err)
		return nil, nil, false
	}
	return set, posts, true
}

func (s *site) page(c *gin.Context, key string) {
	set, posts, ok := s.published(c)
	if !ok {
		return
	}
	seo, err := s.src.PageSEO(c.Request.Context(), key)
	if err != nil {
		s.fail(c, err)
		return
	}
	page := set.Pages[key]
	v := baseView(page.Path)
	v.Title, v.Description, v.Noindex = seo.Title, seo.Description, seo.Noindex
	if v.Title == "" {
		v.Title = page.Title
	}
	if v.Description == "" {
		v.Description = page.Description
	}
	if v.JSONLD, err = jsonLD(page.JSONLD, seo.Schema); err != nil {
		s.fail(c, err)
		return
	}
	v.Posts = cards(posts)
	v.Latest = v.Posts[:min(5, len(v.Posts))]
	s.render(c, set, page.Template, v)
}

func (s *site) post(c *gin.Context) {
	if !slugPattern.MatchString(c.Param("slug")) {
		s.notFound(c)
		return
	}
	set, posts, ok := s.published(c)
	if !ok {
		return
	}
	// PublishedPost never returns a draft.
	p, err := s.src.PublishedPost(c.Request.Context(), c.Param("slug"))
	if err != nil {
		s.fail(c, err)
		return
	}
	v, err := postView(p)
	if err != nil {
		s.fail(c, err)
		return
	}
	body, headings, err := Render(p.Body)
	if err != nil {
		// A stored body that no longer passes the checks is our fault, not the visitor's.
		s.fail(c, fmt.Errorf("post %s: %s", p.Slug, err.Error()))
		return
	}
	v.Body = body
	for _, h := range headings {
		if h.Depth == 2 {
			v.TOC = append(v.TOC, h)
		}
	}
	all := cards(posts)
	v.Latest = all[:min(5, len(all))]
	for _, other := range all {
		if other.Slug == p.Slug {
			v.Post = other
		} else if len(v.Related) < 2 {
			v.Related = append(v.Related, other)
		}
	}
	if v.Post.Slug == "" { // published between the two reads
		v.Post = cards([]Post{p})[0]
	}
	s.render(c, set, set.Post, v)
}

// robots writes the saved rules. A crawler obeys only its most specific group,
// so every group keeps the API blocked, and there is always a "*" group.
func (s *site) robots(c *gin.Context) {
	robots, err := s.src.Robots(c.Request.Context())
	if err != nil {
		s.fail(c, err)
		return
	}
	rules := robots.Rules
	star := false
	for _, r := range rules {
		star = star || r.UserAgent == "*"
	}
	if !star {
		rules = append([]RobotsRule{{UserAgent: "*"}}, rules...)
	}
	// A line break or "#" from a row edited by hand must not add or cut a line.
	clean := strings.NewReplacer("\r", "", "\n", "", "#", "").Replace
	var b strings.Builder
	for _, r := range rules {
		if !agentPattern.MatchString(r.UserAgent) {
			continue
		}
		fmt.Fprintf(&b, "User-agent: %s\n", r.UserAgent)
		for _, p := range r.Allow {
			fmt.Fprintf(&b, "Allow: %s\n", clean(p))
		}
		b.WriteString("Disallow: /api/\n")
		for _, p := range r.Disallow {
			if p != "/api/" {
				fmt.Fprintf(&b, "Disallow: %s\n", clean(p))
			}
		}
		b.WriteString("\n")
	}
	fmt.Fprintf(&b, "Sitemap: %s/sitemap.xml\n", siteURL)
	c.String(http.StatusOK, b.String())
}

// sitemap lists the indexable pages; lastmod only where a real date exists.
func (s *site) sitemap(c *gin.Context) {
	set, posts, ok := s.published(c)
	if !ok {
		return
	}
	var b strings.Builder
	b.WriteString("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n")
	add := func(path, day string) {
		fmt.Fprintf(&b, "  <url><loc>%s%s</loc>", siteURL, template.HTMLEscapeString(path))
		if day != "" {
			fmt.Fprintf(&b, "<lastmod>%s</lastmod>", day)
		}
		b.WriteString("</url>\n")
	}
	latest := ""
	for _, p := range posts {
		latest = max(latest, p.UpdatedOn, p.PublishedOn) // YYYY-MM-DD sorts as text
	}
	for _, p := range Pages {
		seo, err := s.src.PageSEO(c.Request.Context(), p.Key)
		if err != nil {
			s.fail(c, err)
			return
		}
		if seo.Noindex {
			continue
		}
		day := ""
		if p.Key == "blog" {
			day = latest
		}
		add(set.Pages[p.Key].Path, day)
	}
	for _, p := range posts {
		if p.Noindex {
			continue
		}
		day := p.UpdatedOn
		if day == "" {
			day = p.PublishedOn
		}
		add("/blog/"+p.Slug, day)
	}
	b.WriteString("</urlset>\n")
	c.Data(http.StatusOK, "application/xml; charset=utf-8", []byte(b.String()))
}

func (s *site) upload(c *gin.Context) {
	name := c.Param("name")
	if !imageNamePattern.MatchString(name) {
		s.notFound(c)
		return
	}
	file := filepath.Join(s.media, name)
	if _, err := os.Stat(file); err != nil {
		s.notFound(c)
		return
	}
	// The name is a hash of the content, so it never changes.
	c.Header("Cache-Control", "public, max-age=31536000, immutable")
	c.File(file)
}
