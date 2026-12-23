package cms

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/lakhansoni126/ridex/backend/internal/httpx"
	"gopkg.in/yaml.v3"
)

type frontMatter struct {
	Title          string `yaml:"title"`
	Description    string `yaml:"description"`
	Tag            string `yaml:"tag"`
	Date           string `yaml:"date"`
	Updated        string `yaml:"updated"`
	Order          int    `yaml:"order"`
	Draft          bool   `yaml:"draft"`
	Cover          string `yaml:"cover"`
	CoverAlt       string `yaml:"coverAlt"`
	SEOTitle       string `yaml:"seoTitle"`
	SEODescription string `yaml:"seoDescription"`
	Noindex        bool   `yaml:"noindex"`
	Schema         string `yaml:"schema"`
}

// parseMarkdownPost reads a post file of the website's content folder.
func parseMarkdownPost(slug string, data []byte) (Post, error) {
	s := strings.TrimPrefix(strings.ReplaceAll(string(data), "\r\n", "\n"), "\ufeff")
	rest, ok := strings.CutPrefix(s, "---\n")
	if !ok {
		return Post{}, errors.New("missing front matter")
	}
	head, body, ok := strings.Cut(rest, "\n---\n")
	if !ok {
		return Post{}, errors.New("front matter is not closed")
	}
	var f frontMatter
	if err := yaml.Unmarshal([]byte(head), &f); err != nil {
		return Post{}, err
	}
	day := func(v string) string {
		if len(v) > 10 {
			return v[:10]
		}
		return v
	}
	status := "published"
	if f.Draft {
		status = "draft"
	}
	return Post{
		Slug: slug, Title: f.Title, Description: f.Description, Tag: f.Tag, Body: strings.TrimLeft(body, "\n"),
		Status: status, PublishedOn: day(f.Date), UpdatedOn: day(f.Updated), Position: f.Order,
		Cover: f.Cover, CoverAlt: f.CoverAlt, SEOTitle: f.SEOTitle, SEODescription: f.SEODescription,
		Noindex: f.Noindex, Schema: f.Schema,
	}, nil
}

// Import loads blog/*.md, seo/*.json, robots.json and uploads/ from dir. What
// already exists is left alone, so it is safe to run again after fixing an error.
func (s *Store) Import(ctx context.Context, dir, mediaDir string, logf func(string, ...any)) error {
	for _, sub := range []string{"blog", "seo"} {
		if st, err := os.Stat(filepath.Join(dir, sub)); err != nil || !st.IsDir() {
			return fmt.Errorf("%s is not a content folder: %s/ is missing", dir, sub)
		}
	}
	rewrite, err := s.importUploads(ctx, dir, mediaDir)
	if err != nil {
		return err
	}

	existing, err := s.Posts(ctx)
	if err != nil {
		return err
	}
	have := map[string]bool{}
	for _, p := range existing {
		have[p.Slug] = true
	}
	files, err := filepath.Glob(filepath.Join(dir, "blog", "*.md"))
	if err != nil {
		return err
	}
	for _, file := range files {
		slug := strings.TrimSuffix(filepath.Base(file), ".md")
		if have[slug] {
			logf("skipped post %s: already exists", slug)
			continue
		}
		data, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		p, err := parseMarkdownPost(slug, data)
		if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		p.Body, p.Cover = rewrite.Replace(p.Body), rewrite.Replace(p.Cover)
		if _, err := s.SavePost(ctx, p); err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		logf("imported post %s", slug)
	}

	for _, page := range Pages {
		file := filepath.Join(dir, "seo", page.Key+".json")
		var in PageSEO
		if ok, err := readJSON(file, &in); err != nil {
			return err
		} else if !ok || (in.Title == "" && in.Description == "" && !in.Noindex && strings.TrimSpace(in.Schema) == "") {
			continue
		}
		in.Key, in.Version = page.Key, 0
		if _, err := s.SavePage(ctx, in); isStale(err) {
			logf("skipped page %s: already set", page.Key)
		} else if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		} else {
			logf("imported page %s", page.Key)
		}
	}

	file := filepath.Join(dir, "robots.json")
	var robots Robots
	if ok, err := readJSON(file, &robots); err != nil {
		return err
	} else if ok {
		robots.Version = 0
		if _, err := s.SaveRobots(ctx, robots); isStale(err) {
			logf("skipped robots rules: already set")
		} else if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		} else {
			logf("imported robots rules")
		}
	}
	return nil
}

// isStale: saving with version 0 conflicts when a row already exists.
func isStale(err error) bool {
	var he *httpx.Error
	return errors.As(err, &he) && he.Code == http.StatusConflict
}

func readJSON(file string, dst any) (bool, error) {
	data, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(data, dst); err != nil {
		return false, fmt.Errorf("%s: %w", file, err)
	}
	return true, nil
}

// importUploads stores every picture and returns the old-to-new URL rewrite.
// The content repository keeps them in uploads/, this repository in public/uploads.
func (s *Store) importUploads(ctx context.Context, dir, mediaDir string) (*strings.Replacer, error) {
	root := filepath.Join(dir, "uploads")
	if _, err := os.Stat(root); errors.Is(err, fs.ErrNotExist) {
		root = filepath.Join(dir, "..", "..", "public", "uploads")
	}
	urls := map[string]string{}
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if path == root && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		// Regular files only: a symlink could point anywhere.
		if !d.Type().IsRegular() || strings.HasPrefix(d.Name(), ".") {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		url, err := s.saveImage(ctx, mediaDir, data)
		if err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		urls["/uploads/"+filepath.ToSlash(rel)] = url
		return nil
	})
	if err != nil {
		return nil, err
	}
	old := make([]string, 0, len(urls))
	for k := range urls {
		old = append(old, k)
	}
	// Longest first: the replacer takes the first pair that matches.
	sort.Slice(old, func(i, j int) bool { return len(old[i]) > len(old[j]) })
	var pairs []string
	for _, k := range old {
		pairs = append(pairs, k, urls[k])
	}
	return strings.NewReplacer(pairs...), nil
}
