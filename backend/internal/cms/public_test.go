package cms

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

// A tiny template set with the same placeholders as website/; CI renders the real one.
func testSiteDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	m := manifest{Post: "post.html", NotFound: "404.html", Pages: map[string]sitePage{}}
	for _, p := range Pages {
		m.Pages[p.Key] = sitePage{Path: p.Path, Template: "page.html", Title: p.Title, Description: "About " + p.Key}
	}
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	head := `<title>{{.Title}}</title><meta name="description" content="{{.Description}}">` +
		`{{if .JSONLD}}<script type="application/ld+json">{{.JSONLD}}</script>{{end}}`
	for name, src := range map[string]string{
		"pages.json": string(raw),
		"404.html":   "lost",
		"page.html":  head + `{{range .Posts}}<a href="/blog/{{.Slug}}">{{.Title}}</a>{{end}}`,
		"post.html":  head + `<h1>{{.Post.Title}}</h1>{{.Body}}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func get(h http.Handler, host, path string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Host = host
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestPublicPages(t *testing.T) {
	gin.SetMode(gin.TestMode)
	hostile := `</script><script>alert(1)</script>"`
	src := fixtureSource{
		{Slug: "a", Title: hostile, Description: hostile, Body: "Hello **there**", Status: "published", PublishedOn: "2026-12-01"},
		{Slug: "secret", Title: "Secret draft", Status: "draft", PublishedOn: "2026-12-02"},
	}
	h := newSite(src, testSiteDir(t), t.TempDir()).routes()
	do := func(path string) *httptest.ResponseRecorder { return get(h, "goridex.in", path) }

	for _, path := range []string{"/", "/blog", "/blog/a", "/features/live-map"} {
		w := do(path)
		if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "<script>alert") {
			t.Errorf("%s = %d %s", path, w.Code, w.Body)
		}
		if w.Header().Get("Content-Security-Policy") != siteCSP {
			t.Errorf("%s has no CSP", path)
		}
	}
	body := do("/blog/a").Body.String()
	if !strings.Contains(body, "<strong>there</strong>") {
		t.Errorf("body not rendered: %s", body)
	}
	ld := regexp.MustCompile(`(?s)<script type="application/ld\+json">(.*?)</script>`).FindStringSubmatch(body)
	var graph struct {
		Graph []map[string]any `json:"@graph"`
	}
	if ld == nil || json.Unmarshal([]byte(ld[1]), &graph) != nil || len(graph.Graph) != 2 || graph.Graph[0]["headline"] != hostile {
		t.Errorf("JSON-LD wrong: %s", body)
	}

	for _, path := range []string{"/blog/secret", "/blog/none", "/blog/Not_A_Slug", "/features/none", "/uploads/../pages.json", "/pages.json"} {
		if w := do(path); w.Code != http.StatusNotFound || w.Body.String() != "lost" {
			t.Errorf("%s = %d %s", path, w.Code, w.Body)
		}
	}
	for _, path := range []string{"/", "/blog", "/sitemap.xml"} {
		if strings.Contains(do(path).Body.String(), "secret") {
			t.Errorf("%s shows the draft", path)
		}
	}
	sitemap := do("/sitemap.xml").Body.String()
	for _, want := range []string{"<loc>https://goridex.in/</loc>", "<loc>https://goridex.in/blog</loc><lastmod>2026-12-01</lastmod>",
		"<loc>https://goridex.in/blog/a</loc><lastmod>2026-12-01</lastmod>"} {
		if !strings.Contains(sitemap, want) {
			t.Errorf("sitemap misses %s: %s", want, sitemap)
		}
	}
}

// robotsSource serves saved rules; the other reads are not used.
type robotsSource Robots

func (r robotsSource) PublishedPosts(context.Context) ([]Post, error)        { return nil, nil }
func (r robotsSource) PublishedPost(context.Context, string) (Post, error)   { return Post{}, nil }
func (r robotsSource) PageSEO(context.Context, string) (PageSEO, error)      { return PageSEO{}, nil }
func (r robotsSource) Robots(context.Context) (Robots, error)                { return Robots(r), nil }

func TestRobotsAlwaysBlocksAPI(t *testing.T) {
	gin.SetMode(gin.TestMode)
	s := newSite(robotsSource{Rules: []RobotsRule{{UserAgent: "GPTBot", Disallow: []string{"/api/", "/x"}}}}, t.TempDir(), "")
	got := get(s.routes(), "goridex.in", "/robots.txt").Body.String()
	want := "User-agent: *\nDisallow: /api/\n\nUser-agent: GPTBot\nDisallow: /api/\nDisallow: /x\n\nSitemap: https://goridex.in/sitemap.xml\n"
	if got != want {
		t.Errorf("robots.txt = %q", got)
	}
}

func TestCacheReloadsAfterAWrite(t *testing.T) {
	var changes atomic.Uint64
	src := fixtureSource{{Slug: "a", Status: "published"}}
	c := newCache(&src, &changes)
	has := func(slug string) bool {
		_, err := c.PublishedPost(context.Background(), slug)
		return err == nil
	}
	if !has("a") {
		t.Fatal("a is missing")
	}
	src = fixtureSource{{Slug: "b", Status: "published"}}
	if !has("a") || has("b") {
		t.Error("read again without a write")
	}
	changes.Add(1)
	if has("a") || !has("b") {
		t.Error("stale after a write")
	}
	src = nil
	c.expires = time.Now()
	if has("b") {
		t.Error("stale after the TTL")
	}
}

func TestTemplatesKeepLastGoodSet(t *testing.T) {
	dir := testSiteDir(t)
	l := &loader{dir: filepath.Join(dir, "absent")}
	if _, err := l.get(); err == nil {
		t.Fatal("an absent folder loaded")
	}
	l = &loader{dir: dir}
	first, err := l.get()
	if err != nil {
		t.Fatal(err)
	}
	write := func(src string) *siteSet {
		if err := os.WriteFile(filepath.Join(dir, "page.html"), []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
		set, err := l.get()
		if err != nil {
			t.Fatal(err)
		}
		return set
	}
	for _, broken := range []string{"{{if}}", "{{.NoSuchField}}", ""} {
		if write(broken) != first {
			t.Errorf("%q replaced the good set", broken)
		}
	}
	if write("<p>new and longer</p>") == first {
		t.Error("a good change was not loaded")
	}
}

func TestHostsAreSeparate(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := NewHTTPServer(nil, t.TempDir(), testSiteDir(t)).Handler
	// robots.txt needs the database; the 404 page does not.
	for _, host := range []string{"goridex.in", "www.goridex.in"} {
		if w := get(h, host, "/login"); w.Code != http.StatusNotFound || w.Body.String() != "lost" {
			t.Errorf("%s/login = %d %s", host, w.Code, w.Body)
		}
	}
	if w := get(h, adminHost, "/login"); w.Code != http.StatusOK {
		t.Errorf("admin login = %d", w.Code)
	}
	if w := get(h, "evil.example", "/"); w.Code != http.StatusNotFound {
		t.Errorf("unknown host = %d", w.Code)
	}
}

func TestRenderFixtures(t *testing.T) {
	gin.SetMode(gin.TestMode)
	out := t.TempDir()
	if err := RenderFixtures(testSiteDir(t), out); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"index.html", "features/live-map.html", "blog/plan-the-route.html", "sitemap.xml", "uploads/" + fixtureCover} {
		if _, err := os.Stat(filepath.Join(out, name)); err != nil {
			t.Error(err)
		}
	}
	if _, err := os.Stat(filepath.Join(out, "blog/unfinished-notes.html")); err == nil {
		t.Error("the draft was rendered")
	}
}
