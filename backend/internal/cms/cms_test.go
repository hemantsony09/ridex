package cms

import (
	"bytes"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestRenderRejectsActiveContent(t *testing.T) {
	bad := []string{
		`<script>alert(1)</script>`,
		`hello <img src=x onerror=alert(1)>`,
		`<!-- comment -->`,
		`[x](javascript:alert(1))`,
		`[x](JaVaScRiPt:alert(1))`,
		`[x](javascript&colon;alert(1))`,
		`[x](&#106;avascript:alert(1))`,
		"[x][y]\n\n[y]: data:text/html,hi",
		`<javascript:alert(1)>`,
		`![x](https://evil.example/a.png)`,
		`![x](/uploads/../a.png)`,
		`![x](data:image/png;base64,AAAA)`,
		"## [t](vbscript:x)",
	}
	for _, body := range bad {
		if html, _, err := Render(body); err == nil {
			t.Errorf("Render(%q) accepted: %s", body, html)
		}
	}
}

func TestRenderMarkdown(t *testing.T) {
	html, headings, err := Render("## Agree on the *route*, and the stops!\n\n## Agree on the route, and the stops\n\n" +
		"| a |\n|--:|\n| 1 |\n\n![p](/uploads/a.jpg) [ok](/blog) <a@b.co> www.example.com `<script>`\n")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`id="agree-on-the-route-and-the-stops"`, `id="agree-on-the-route-and-the-stops-1"`,
		`align="right"`, `src="/uploads/a.jpg"`, `href="mailto:a@b.co"`, `&lt;script&gt;`,
	} {
		if !strings.Contains(string(html), want) {
			t.Errorf("missing %s in %s", want, html)
		}
	}
	if strings.Contains(string(html), "style=") {
		t.Errorf("inline style in %s", html)
	}
	if len(headings) != 2 || headings[0].Text != "Agree on the route, and the stops!" {
		t.Errorf("headings = %+v", headings)
	}
}

func TestNormalizeSchema(t *testing.T) {
	got, err := normalizeSchema(`{"@context":"https://schema.org","@type":"FAQPage","name":"</script>"}`)
	if err != nil || got != `[{"@type":"FAQPage","name":"\u003c/script\u003e"}]` {
		t.Fatalf("got %s, %v", got, err)
	}
	for _, bad := range []string{`{`, `"x"`, `{"name":"x"}`, `{"@type":"Product"}`, `{} {}`,
		`{"@type":"FAQPage","mainEntity":[{"@type":"Review"}]}`} {
		if _, err := normalizeSchema(bad); err == nil {
			t.Errorf("normalizeSchema(%s) accepted", bad)
		}
	}
}

func TestNormalizeRobots(t *testing.T) {
	ok := Robots{Rules: []RobotsRule{{UserAgent: "*", Disallow: []string{"/drafts/"}}, {UserAgent: "GPTBot"}}}
	if _, err := normalizeRobots(ok); err != nil {
		t.Fatal(err)
	}
	for _, r := range []RobotsRule{
		{UserAgent: "* x"},
		{UserAgent: "*", Disallow: []string{"/"}},
		{UserAgent: "Googlebot", Disallow: []string{"/blog"}},
		{UserAgent: "*", Disallow: []string{"/features"}},
		{UserAgent: "*", Disallow: []string{"/con*"}},
		{UserAgent: "*", Disallow: []string{"/contact$"}},
		{UserAgent: "*", Disallow: []string{"/blog/"}},
		{UserAgent: "*", Disallow: []string{"/x\nDisallow: /"}},
	} {
		if _, err := normalizeRobots(Robots{Rules: []RobotsRule{r}}); err == nil {
			t.Errorf("accepted %+v", r)
		}
	}
}

func TestNoindexProtectedPages(t *testing.T) {
	for _, key := range []string{"home", "features", "blog", "contact"} {
		if _, err := normalizePage(PageSEO{Key: key, Noindex: true}); err == nil {
			t.Errorf("%s accepted noindex", key)
		}
	}
	if _, err := normalizePage(PageSEO{Key: "privacy", Noindex: true}); err != nil {
		t.Error(err)
	}
}

func TestParseMarkdownPost(t *testing.T) {
	p, err := parseMarkdownPost("a-post", []byte("---\r\ntitle: T\r\ndescription: D\r\ntag: Safety\r\ndate: 2026-12-22\r\norder: 3\r\n---\r\n\r\nBody\r\n"))
	if err != nil {
		t.Fatal(err)
	}
	if p.PublishedOn != "2026-12-22" || p.Status != "published" || p.Position != 3 || p.Body != "Body\n" {
		t.Fatalf("got %+v", p)
	}
	if _, err := normalizePost(p); err != nil {
		t.Fatal(err)
	}
}

func TestSessionExpiry(t *testing.T) {
	now := time.Now()
	cases := []struct {
		age, idle time.Duration
		live      bool
	}{
		{time.Hour, time.Minute, true},
		{3 * time.Hour, 2 * time.Hour, false},
		{12 * time.Hour, time.Minute, false},
		{11 * time.Hour, 119 * time.Minute, true},
	}
	for _, c := range cases {
		if got := sessionLive(now.Add(-c.age), now.Add(-c.idle), now); got != c.live {
			t.Errorf("age %v idle %v = %v", c.age, c.idle, got)
		}
	}
}

// Only requests that never reach the database (the pool is nil).
func TestGuardAuthAndLoginLimit(t *testing.T) {
	gin.SetMode(gin.TestMode)
	s := newServer(nil, t.TempDir())
	r := s.routes()
	do := func(method, host, origin, path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(`{"password":"x"}`))
		req.Host = host
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	for i := 0; i < 5; i++ {
		s.limiter.Allow("192.0.2.1") // httptest's remote address
	}
	cases := []struct {
		method, host, origin, path string
		want                       int
	}{
		{"GET", "evil.example", "", "/login", http.StatusNotFound},
		{"GET", adminHost, "", "/login", http.StatusOK},
		{"GET", adminHost, "", "/assets/app.js", http.StatusOK},
		{"GET", adminHost, "", "/", http.StatusSeeOther},
		{"GET", adminHost, "", "/api/posts", http.StatusUnauthorized},
		{"POST", adminHost, adminOrigin, "/api/posts", http.StatusUnauthorized},
		{"POST", adminHost, "", "/login", http.StatusForbidden},
		{"POST", adminHost, "https://goridex.in", "/login", http.StatusForbidden},
		{"POST", adminHost, "null", "/api/posts", http.StatusForbidden},
		{"POST", adminHost, adminOrigin, "/login", http.StatusTooManyRequests},
		{"POST", adminHost, adminOrigin, "/signup", http.StatusNotFound},
		{"DELETE", adminHost, adminOrigin, "/api/posts/1", http.StatusUnauthorized},
		{"DELETE", adminHost, "", "/api/images/a.png", http.StatusForbidden},
	}
	for _, c := range cases {
		if w := do(c.method, c.host, c.origin, c.path); w.Code != c.want {
			t.Errorf("%s %s%s origin %q = %d, want %d", c.method, c.host, c.path, c.origin, w.Code, c.want)
		}
	}
	h := do("GET", adminHost, "", "/login").Header()
	if h.Get("Clear-Site-Data") != `"storage"` || h.Get("Referrer-Policy") != "same-origin" ||
		h.Get("Content-Security-Policy") != csp || !strings.Contains(h.Get("X-Robots-Tag"), "noindex") {
		t.Errorf("headers = %v", h)
	}
	s.limiter.Reset("192.0.2.1")
	s.hashing <- struct{}{} // another sign-in holds the bcrypt slot
	if w := do("POST", adminHost, adminOrigin, "/login"); w.Code != http.StatusServiceUnavailable {
		t.Errorf("busy login = %d, want 503", w.Code)
	}
}

func TestProcessImage(t *testing.T) {
	encode := func(w, h int) []byte {
		var b bytes.Buffer
		if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, w, h))); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	out, err := processImage(append(encode(4, 3), "<script>alert(1)</script>"...))
	if err != nil {
		t.Fatal(err)
	}
	if !imageNamePattern.MatchString(out.Name) || out.Width != 4 || out.Height != 3 || bytes.Contains(out.Data, []byte("<script>")) {
		t.Errorf("got %s %dx%d", out.Name, out.Width, out.Height)
	}
	for name, data := range map[string][]byte{
		"text":      []byte("<svg></svg>"),
		"gif":       []byte("GIF89a"),
		"truncated": encode(4, 3)[:20],
		"too wide":  encode(maxImageSide+1, 1),
		"too large": make([]byte, maxImageBytes+1),
	} {
		if _, err := processImage(data); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}
