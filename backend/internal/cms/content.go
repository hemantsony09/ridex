// Package cms is the database-backed website CMS: content validation, storage,
// the public pages on goridex.in and the admin screens on admin.goridex.in.
package cms

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/lakhansoni126/ridex/backend/internal/httpx"
	"github.com/lakhansoni126/ridex/backend/internal/service"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// Post is one journal article. Dates are "YYYY-MM-DD"; UpdatedOn may be "".
type Post struct {
	ID             int64  `json:"id"`
	Slug           string `json:"slug"`
	Title          string `json:"title"`
	Description    string `json:"description"`
	Tag            string `json:"tag"`
	Body           string `json:"body"`
	Status         string `json:"status"` // draft | published
	PublishedOn    string `json:"published_on"`
	UpdatedOn      string `json:"updated_on"`
	Position       int    `json:"position"` // 0 = unset; orders posts of the same day
	Cover          string `json:"cover"`
	CoverAlt       string `json:"cover_alt"`
	SEOTitle       string `json:"seo_title"`
	SEODescription string `json:"seo_description"`
	Noindex        bool   `json:"noindex"`
	Schema         string `json:"schema"` // "" or a JSON array of JSON-LD nodes without @context
	Version        int    `json:"version"`
	Locked         bool   `json:"locked"` // published once: the slug cannot change
}

// PageSEO holds the overrides of one fixed page. Blank fields keep the page's own text.
type PageSEO struct {
	Key         string `json:"key"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Noindex     bool   `json:"noindex"`
	Schema      string `json:"schema"`
	Version     int    `json:"version"`
}

// RobotsRule is one crawler group. "Disallow: /api/" is implied for every group.
type RobotsRule struct {
	UserAgent string   `json:"userAgent"`
	Allow     []string `json:"allow"`
	Disallow  []string `json:"disallow"`
}

// Robots is the editable part of robots.txt.
type Robots struct {
	Rules   []RobotsRule `json:"rules"`
	Version int          `json:"version"`
}

// Page is a fixed page of the website and its built-in title.
type Page struct {
	Key, Path, Title string
	MustIndex        bool
}

// Pages mirrors the fixed pages in website/src/data/pages.js.
var Pages = []Page{
	{"home", "/", "RIDEX: Group Ride App for Cars and Motorcycles in India", true},
	{"features", "/features", "RIDEX Features: Group Rides, Live Map, Feed and Recording", true},
	{"blog", "/blog", "RIDEX Blog: Group Riding and Road Trip Guides", true},
	{"contact", "/contact", "Early Access and Contact | RIDEX", true},
	{"privacy", "/privacy", "RIDEX Privacy Policy (Draft)", false},
	{"terms", "/terms", "RIDEX Terms of Use (Draft)", false},
	{"feature-group-rides", "/features/group-rides", "Group Rides for Cars and Bikes: Public or Private | RIDEX", false},
	{"feature-live-map", "/features/live-map", "Live Ride Map and Timed Location Sharing | RIDEX", false},
	{"feature-community", "/features/community", "Friends and Community Feed for Riders and Drivers | RIDEX", false},
	{"feature-ride-recording", "/features/ride-recording", "Ride Recording, Replay and Export on Android | RIDEX", false},
}

func pageByKey(key string) (Page, bool) {
	for _, p := range Pages {
		if p.Key == key {
			return p, true
		}
	}
	return Page{}, false
}

// postTitle is the <title> a post renders with.
func postTitle(title, seoTitle string) string {
	if seoTitle != "" {
		return seoTitle
	}
	return title + " | RIDEX"
}

// ---- markdown ----

// WithUnsafe must never be added: the output is served as trusted HTML.
var markdown = goldmark.New(goldmark.WithExtensions(
	extension.NewTable(extension.WithTableCellAlignMethod(extension.TableCellAlignAttribute)), // the CSP blocks style=""
	extension.Strikethrough,
	extension.Linkify,
))

var uploadPattern = regexp.MustCompile(`^/uploads/[A-Za-z0-9_.-]+\.(jpe?g|png|webp)$`)

const maxBody = 200_000

// Heading is one entry of the "On this page" list.
type Heading struct {
	Depth int
	Text  string
	ID    string
}

// Render converts post markdown to HTML. It rejects raw HTML, unsafe link
// schemes and images that are not uploads, so saving and rendering share one check.
func Render(body string) (template.HTML, []Heading, error) {
	if len(body) > maxBody {
		return "", nil, httpx.BadRequest("the article is too long")
	}
	src := []byte(body)
	doc := markdown.Parser().Parse(text.NewReader(src))
	var headings []Heading
	seen := map[string]int{}
	err := ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch v := n.(type) {
		case *ast.RawHTML, *ast.HTMLBlock:
			return ast.WalkStop, httpx.BadRequest("HTML code is not allowed in the article; remove it")
		case *ast.Link:
			if err := checkLink(string(util.URLEscape(v.Destination, true))); err != nil {
				return ast.WalkStop, err
			}
		case *ast.AutoLink:
			u := string(util.URLEscape(v.URL(src), false))
			if v.AutoLinkType == ast.AutoLinkEmail && !strings.HasPrefix(strings.ToLower(u), "mailto:") {
				u = "mailto:" + u
			}
			if err := checkLink(u); err != nil {
				return ast.WalkStop, err
			}
		case *ast.Image:
			if !isUpload(string(util.URLEscape(v.Destination, true))) {
				return ast.WalkStop, httpx.BadRequest("only uploaded pictures (/uploads/...) can be used in the article")
			}
		case *ast.Heading:
			t := strings.TrimSpace(nodeText(v, src))
			id := slugID(t, seen)
			v.SetAttributeString("id", []byte(id))
			headings = append(headings, Heading{Depth: v.Level, Text: t, ID: id})
		}
		return ast.WalkContinue, nil
	})
	if err != nil {
		return "", nil, err
	}
	var buf bytes.Buffer
	if err := markdown.Renderer().Render(&buf, src, doc); err != nil {
		return "", nil, err
	}
	return template.HTML(buf.String()), headings, nil
}

func isUpload(s string) bool { return uploadPattern.MatchString(s) && !strings.Contains(s, "..") }

// checkLink takes the destination exactly as it will appear in the href.
func checkLink(dest string) error {
	u, err := url.Parse(dest)
	if err == nil {
		switch u.Scheme {
		case "", "http", "https", "mailto":
			return nil
		}
	}
	return httpx.BadRequest("only web, email (mailto:) and relative links are allowed")
}

func nodeText(n ast.Node, src []byte) string {
	var b strings.Builder
	for c := n.FirstChild(); c != nil; c = c.NextSibling() {
		switch v := c.(type) {
		case *ast.Text:
			t := util.UnescapePunctuations(v.Segment.Value(src))
			b.Write(util.ResolveEntityNames(util.ResolveNumericReferences(t)))
			if v.SoftLineBreak() {
				b.WriteByte(' ')
			}
		case *ast.String:
			b.Write(v.Value)
		case *ast.AutoLink:
			b.Write(v.Label(src))
		default:
			b.WriteString(nodeText(v, src))
		}
	}
	return b.String()
}

// slugID reproduces github-slugger, which gave the Astro site its heading ids.
func slugID(s string, seen map[string]int) string {
	base := strings.Map(func(r rune) rune {
		switch {
		case r == ' ':
			return '-'
		case r == '-' || unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r) || unicode.Is(unicode.Pc, r):
			return r
		}
		return -1
	}, strings.ToLower(s))
	id := base
	for {
		if _, taken := seen[id]; !taken {
			break
		}
		seen[base]++
		id = fmt.Sprintf("%s-%d", base, seen[base])
	}
	seen[id] = 0
	return id
}

// ---- JSON-LD ----

// Keep in step with TYPES in website/scripts/validate-dist.mjs.
var schemaTypes = func() map[string]bool {
	m := map[string]bool{}
	for _, t := range strings.Fields(`Organization MobileApplication SoftwareApplication BreadcrumbList ListItem ItemList
		Article BlogPosting NewsArticle Blog WebSite WebPage AboutPage ContactPage CollectionPage
		FAQPage Question Answer HowTo HowToSection HowToStep HowToSupply HowToTool
		ImageObject VideoObject Person Event Place PostalAddress ContactPoint Offer`) {
		m[t] = true
	}
	return m
}()

// normalizeSchema parses extra JSON-LD and re-marshals it as an array of nodes.
// json.Marshal escapes <, > and &, so the result cannot close a <script> tag.
func normalizeSchema(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	bad := httpx.BadRequest(`the Schema field must be JSON objects that each have an "@type"`)
	if len(raw) > 20_000 {
		return "", httpx.BadRequest("the Schema field is too long")
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return "", httpx.BadRequest("the Schema field is not valid JSON")
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return "", httpx.BadRequest("the Schema field is not valid JSON")
	}
	nodes, ok := v.([]any)
	if !ok {
		m, isObj := v.(map[string]any)
		if !isObj {
			return "", bad
		}
		if graph := m["@graph"]; graph != nil {
			if nodes, ok = graph.([]any); !ok {
				return "", bad
			}
		} else {
			nodes = []any{m}
		}
	}
	if len(nodes) == 0 {
		return "", nil
	}
	for _, n := range nodes {
		m, ok := n.(map[string]any)
		if !ok {
			return "", bad
		}
		delete(m, "@context")
		if m["@type"] == nil {
			return "", bad
		}
		if err := checkTypes(m); err != nil {
			return "", err
		}
	}
	out, err := json.Marshal(nodes)
	return string(out), err
}

func checkTypes(v any) error {
	switch x := v.(type) {
	case map[string]any:
		if t := x["@type"]; t != nil {
			list, ok := t.([]any)
			if !ok {
				list = []any{t}
			}
			for _, one := range list {
				if s, ok := one.(string); !ok || !schemaTypes[s] {
					return httpx.BadRequest(fmt.Sprintf("the schema type %q is not allowed", fmt.Sprint(one)))
				}
			}
		}
		for _, child := range x {
			if err := checkTypes(child); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range x {
			if err := checkTypes(child); err != nil {
				return err
			}
		}
	}
	return nil
}

// ---- robots ----

var (
	agentPattern = regexp.MustCompile(`^(\*|[A-Za-z_-]+)$`)
	rulePattern  = regexp.MustCompile(`^/[A-Za-z0-9\-._~%!$&'()*+,;=:@/?]*$`)
)

func normalizeRobots(in Robots) (Robots, error) {
	if len(in.Rules) > 20 {
		return in, httpx.BadRequest("too many robots rules")
	}
	rules := []RobotsRule{}
	for _, r := range in.Rules {
		r.UserAgent = strings.TrimSpace(r.UserAgent)
		if !agentPattern.MatchString(r.UserAgent) || len(r.UserAgent) > 60 {
			return in, httpx.BadRequest("a robot name must be * or made of letters, - and _")
		}
		var err error
		if r.Allow, err = cleanPaths(r.Allow); err != nil {
			return in, err
		}
		if r.Disallow, err = cleanPaths(r.Disallow); err != nil {
			return in, err
		}
		rules = append(rules, r)
	}
	in.Rules = rules

	bots := []string{"*", "Googlebot", "Bingbot"}
	for _, r := range rules {
		bots = append(bots, r.UserAgent)
	}
	// The "any-post" paths stop a rule from hiding every post or feature page.
	paths := []string{"/blog/any-post", "/features/any-feature"}
	for _, p := range Pages {
		paths = append(paths, p.Path)
	}
	for _, bot := range bots {
		for _, p := range paths {
			if isBlocked(rules, bot, p) {
				return in, httpx.BadRequest(fmt.Sprintf("these rules block %s for %s; that page must stay visible to search engines", p, bot))
			}
		}
	}
	return in, nil
}

func cleanPaths(in []string) ([]string, error) {
	out := []string{}
	for _, p := range in {
		if p = strings.TrimSpace(p); p == "" {
			continue
		}
		if len(p) > 200 || !rulePattern.MatchString(p) {
			return nil, httpx.BadRequest("a robots address must start with / and contain no spaces or #")
		}
		out = append(out, p)
	}
	if len(out) > 50 {
		return nil, httpx.BadRequest("too many robots addresses")
	}
	return out, nil
}

// isBlocked follows RFC 9309: the bot's own groups, else "*"; the longest
// matching rule wins and Allow wins a tie.
func isBlocked(rules []RobotsRule, bot, path string) bool {
	pick := func(agent string) (out []RobotsRule) {
		for _, r := range rules {
			if strings.EqualFold(r.UserAgent, agent) {
				out = append(out, r)
			}
		}
		return out
	}
	group := pick(bot)
	if len(group) == 0 {
		group = pick("*")
	}
	best, blocked := 0, false
	match := func(patterns []string, allow bool) {
		for _, p := range patterns {
			expr := strings.ReplaceAll(regexp.QuoteMeta(p), `\*`, `.*`)
			if strings.HasSuffix(expr, `\$`) {
				expr = strings.TrimSuffix(expr, `\$`) + `$`
			}
			if regexp.MustCompile(`^`+expr).MatchString(path) && (len(p) > best || (len(p) == best && allow)) {
				best, blocked = len(p), !allow
			}
		}
	}
	for _, r := range group {
		match(r.Disallow, false)
	}
	for _, r := range group {
		match(r.Allow, true)
	}
	return blocked
}

// ---- field checks ----

var slugPattern = regexp.MustCompile(`^[a-z0-9-]{1,100}$`)

// field trims *s and enforces min..max runes of storable text.
func field(name string, s *string, min, max int) error {
	if !utf8.ValidString(*s) || strings.ContainsRune(*s, 0) {
		return httpx.BadRequest(name + " has invalid characters")
	}
	t, err := service.TrimmedText(name, *s, min, max)
	*s = t
	return err
}

func validDate(s string) bool {
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

func normalizePost(p Post) (Post, error) {
	for _, f := range []struct {
		name     string
		s        *string
		min, max int
	}{
		{"title", &p.Title, 1, 200},
		{"short summary", &p.Description, 1, 500},
		{"topic", &p.Tag, 1, 40},
		{"cover description", &p.CoverAlt, 0, 300},
		{"search result title", &p.SEOTitle, 0, 200},
		{"search result description", &p.SEODescription, 0, 500},
	} {
		if err := field(f.name, f.s, f.min, f.max); err != nil {
			return p, err
		}
	}
	if !slugPattern.MatchString(p.Slug) {
		return p, httpx.BadRequest(`the web address may only use small letters, numbers and "-"`)
	}
	if p.Status != "draft" && p.Status != "published" {
		return p, httpx.BadRequest("status must be draft or published")
	}
	if !validDate(p.PublishedOn) || (p.UpdatedOn != "" && !validDate(p.UpdatedOn)) {
		return p, httpx.BadRequest("dates must be YYYY-MM-DD")
	}
	if p.Position < 0 || p.Position > 1_000_000 {
		return p, httpx.BadRequest("position is out of range")
	}
	if p.Cover != "" && (len(p.Cover) > 200 || !isUpload(p.Cover)) {
		return p, httpx.BadRequest("the cover must be an uploaded picture (/uploads/...)")
	}
	if !utf8.ValidString(p.Body) || strings.ContainsRune(p.Body, 0) {
		return p, httpx.BadRequest("the article has invalid characters")
	}
	if _, _, err := Render(p.Body); err != nil {
		return p, err
	}
	var err error
	p.Schema, err = normalizeSchema(p.Schema)
	return p, err
}

func normalizePage(p PageSEO) (PageSEO, error) {
	page, ok := pageByKey(p.Key)
	if !ok {
		return p, httpx.NotFound("unknown page")
	}
	if err := field("search result title", &p.Title, 0, 200); err != nil {
		return p, err
	}
	if err := field("search result description", &p.Description, 0, 500); err != nil {
		return p, err
	}
	if p.Noindex && page.MustIndex {
		return p, httpx.BadRequest("the Home, Features, Journal and Contact pages cannot be hidden from search engines")
	}
	var err error
	p.Schema, err = normalizeSchema(p.Schema)
	return p, err
}
