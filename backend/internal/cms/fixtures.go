package cms

// `cms render`: the public pages rendered from fixture posts, without a database,
// so CI can check the real templates with website/tests/dist.test.js.

import (
	"bytes"
	"context"
	"embed"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"github.com/lakhansoni126/ridex/backend/internal/httpx"
)

//go:embed fixtures/*.md
var fixtureFS embed.FS

// fixtureCover is the picture the fixture posts use as cover.
const fixtureCover = "00000000000000000000000000000000.png"

type fixtureSource []Post

func loadFixtures() (fixtureSource, error) {
	files, err := fixtureFS.ReadDir("fixtures")
	if err != nil {
		return nil, err
	}
	var out fixtureSource
	for _, f := range files {
		data, err := fixtureFS.ReadFile(path.Join("fixtures", f.Name()))
		if err != nil {
			return nil, err
		}
		p, err := parseMarkdownPost(strings.TrimSuffix(f.Name(), ".md"), data)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", f.Name(), err)
		}
		if p, err = normalizePost(p); err != nil {
			return nil, fmt.Errorf("%s: %w", f.Name(), err)
		}
		out = append(out, p)
	}
	// The order of Store.PublishedPosts.
	position := func(p Post) int {
		if p.Position == 0 {
			return 1 << 30
		}
		return p.Position
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.PublishedOn != b.PublishedOn {
			return a.PublishedOn > b.PublishedOn
		}
		if position(a) != position(b) {
			return position(a) < position(b)
		}
		return a.Slug < b.Slug
	})
	return out, nil
}

func (f fixtureSource) PublishedPosts(context.Context) ([]Post, error) {
	var out []Post
	for _, p := range f {
		if p.Status == "published" {
			out = append(out, p)
		}
	}
	return out, nil
}

func (f fixtureSource) PublishedPost(_ context.Context, slug string) (Post, error) {
	for _, p := range f {
		if p.Slug == slug && p.Status == "published" {
			return p, nil
		}
	}
	return Post{}, httpx.NotFound("post not found")
}

func (f fixtureSource) PageSEO(_ context.Context, key string) (PageSEO, error) {
	return PageSEO{Key: key}, nil
}

func (f fixtureSource) Robots(context.Context) (Robots, error) {
	return Robots{Rules: []RobotsRule{{UserAgent: "*"}}}, nil
}

// RenderFixtures writes every public page to outDir, under the file names the
// web server would use for its address.
func RenderFixtures(siteDir, outDir string) error {
	src, err := loadFixtures()
	if err != nil {
		return err
	}
	if _, err := loadSite(siteDir); err != nil {
		return fmt.Errorf("site templates in %s: %w", siteDir, err)
	}
	handler := newSite(src, siteDir, "").routes()

	files := map[string]string{"/robots.txt": "robots.txt", "/sitemap.xml": "sitemap.xml"}
	for _, p := range Pages {
		files[p.Path] = strings.TrimPrefix(p.Path, "/") + ".html"
	}
	files["/"] = "index.html"
	for _, p := range src {
		if p.Status == "published" {
			files["/blog/"+p.Slug] = "blog/" + p.Slug + ".html"
		}
	}
	write := func(name string, data []byte) error {
		file := filepath.Join(outDir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			return err
		}
		return os.WriteFile(file, data, 0o644)
	}
	for url, name := range files {
		req := httptest.NewRequest(http.MethodGet, url, nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			return fmt.Errorf("%s answered %d", url, w.Code)
		}
		if err := write(name, w.Body.Bytes()); err != nil {
			return err
		}
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewGray(image.Rect(0, 0, 4, 3))); err != nil {
		return err
	}
	return write("uploads/"+fixtureCover, picture.Bytes())
}
