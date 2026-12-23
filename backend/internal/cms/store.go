package cms

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lakhansoni126/ridex/backend/internal/httpx"
)

// Store reads and writes the cms_* tables.
type Store struct {
	db      *pgxpool.Pool
	changes atomic.Uint64 // counts writes, so the public cache knows it is stale
}

func NewStore(db *pgxpool.Pool) *Store { return &Store{db: db} }

var errStale = httpx.Conflict("this was changed elsewhere since you opened it; reload before saving")

// writeLock serialises content writes (server and importer), so the
// read-then-write version and unique-title checks cannot race.
const writeLock int64 = 0x52494445580005

func (s *Store) write(ctx context.Context, fn func(pgx.Tx) error) error {
	// Counted even when it fails: a commit can succeed and still report an error.
	defer s.changes.Add(1)
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, writeLock); err != nil {
			return err
		}
		return fn(tx)
	})
}

const postColumns = `id, slug, title, description, tag, body_md, status,
	to_char(published_on,'YYYY-MM-DD'), COALESCE(to_char(updated_on,'YYYY-MM-DD'),''),
	COALESCE(position,0), cover, cover_alt, seo_title, seo_description, noindex, schema_json,
	version, first_published_at IS NOT NULL`

const postOrder = ` ORDER BY published_on DESC, position ASC NULLS LAST, slug`

func scanPost(row pgx.Row) (Post, error) {
	var p Post
	err := row.Scan(&p.ID, &p.Slug, &p.Title, &p.Description, &p.Tag, &p.Body, &p.Status,
		&p.PublishedOn, &p.UpdatedOn, &p.Position, &p.Cover, &p.CoverAlt, &p.SEOTitle,
		&p.SEODescription, &p.Noindex, &p.Schema, &p.Version, &p.Locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, httpx.NotFound("post not found")
	}
	return p, err
}

func (s *Store) posts(ctx context.Context, where string) ([]Post, error) {
	rows, err := s.db.Query(ctx, `SELECT `+postColumns+` FROM cms_posts `+where+postOrder)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Post{}
	for rows.Next() {
		p, err := scanPost(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ---- public reads, for the site renderer ----

// PublishedPosts returns published posts, newest first. Drafts never appear.
func (s *Store) PublishedPosts(ctx context.Context) ([]Post, error) {
	return s.posts(ctx, `WHERE status='published'`)
}

// PublishedPost returns one published post, or a 404 httpx error.
func (s *Store) PublishedPost(ctx context.Context, slug string) (Post, error) {
	return scanPost(s.db.QueryRow(ctx, `SELECT `+postColumns+` FROM cms_posts WHERE slug=$1 AND status='published'`, slug))
}

// PageSEO returns the overrides of a page in Pages; blank when never edited.
func (s *Store) PageSEO(ctx context.Context, key string) (PageSEO, error) {
	p := PageSEO{Key: key}
	if _, ok := pageByKey(key); !ok {
		return p, httpx.NotFound("unknown page")
	}
	err := s.db.QueryRow(ctx, `SELECT title, description, noindex, schema_json, version FROM cms_pages WHERE key=$1`, key).
		Scan(&p.Title, &p.Description, &p.Noindex, &p.Schema, &p.Version)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, nil
	}
	return p, err
}

// Robots returns the saved rules, or allow-everything when never edited.
func (s *Store) Robots(ctx context.Context) (Robots, error) {
	out := Robots{Rules: []RobotsRule{{UserAgent: "*", Allow: []string{}, Disallow: []string{}}}}
	var raw []byte
	var version int
	err := s.db.QueryRow(ctx, `SELECT value, version FROM cms_settings WHERE key='robots'`).Scan(&raw, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	out = Robots{}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, err
	}
	out.Version = version
	return out, nil
}

// ---- admin reads and writes ----

// Posts returns every post, drafts included.
func (s *Store) Posts(ctx context.Context) ([]Post, error) { return s.posts(ctx, "") }

// Post returns one post by id, drafts included.
func (s *Store) Post(ctx context.Context, id int64) (Post, error) {
	return scanPost(s.db.QueryRow(ctx, `SELECT `+postColumns+` FROM cms_posts WHERE id=$1`, id))
}

// SavePost creates (ID 0) or updates a post and returns the stored row.
func (s *Store) SavePost(ctx context.Context, in Post) (Post, error) {
	p, err := normalizePost(in)
	if err != nil {
		return Post{}, err
	}
	err = s.write(ctx, func(tx pgx.Tx) error {
		if p.ID != 0 {
			var slug string
			var version int
			var locked bool
			err := tx.QueryRow(ctx, `SELECT slug, version, first_published_at IS NOT NULL FROM cms_posts WHERE id=$1`, p.ID).
				Scan(&slug, &version, &locked)
			if errors.Is(err, pgx.ErrNoRows) {
				return httpx.NotFound("post not found")
			}
			if err != nil {
				return err
			}
			if version != p.Version {
				return errStale
			}
			if locked && slug != p.Slug {
				return httpx.BadRequest("the web address cannot change after a post has been published")
			}
		}
		if err := uniqueTitle(ctx, tx, postTitle(p.Title, p.SEOTitle), p.ID, ""); err != nil {
			return err
		}
		args := []any{p.Slug, p.Title, p.Description, p.Tag, p.Body, p.Status, p.PublishedOn, p.UpdatedOn,
			p.Position, p.Cover, p.CoverAlt, p.SEOTitle, p.SEODescription, p.Noindex, p.Schema}
		query := `
			INSERT INTO cms_posts(slug, title, description, tag, body_md, status, published_on, updated_on,
			  position, cover, cover_alt, seo_title, seo_description, noindex, schema_json, first_published_at)
			VALUES ($1,$2,$3,$4,$5,$6::text,($7::text)::date,NULLIF($8::text,'')::date,
			  NULLIF($9::int,0),$10,$11,$12,$13,$14,$15, CASE WHEN $6::text='published' THEN now() END)
			RETURNING ` + postColumns
		if p.ID != 0 {
			query = `
				UPDATE cms_posts SET slug=$1, title=$2, description=$3, tag=$4, body_md=$5, status=$6::text,
				  published_on=($7::text)::date, updated_on=NULLIF($8::text,'')::date, position=NULLIF($9::int,0),
				  cover=$10, cover_alt=$11, seo_title=$12, seo_description=$13, noindex=$14, schema_json=$15,
				  first_published_at=COALESCE(first_published_at, CASE WHEN $6::text='published' THEN now() END),
				  version=version+1, updated_at=now()
				WHERE id=$16
				RETURNING ` + postColumns
			args = append(args, p.ID)
		}
		p, err = scanPost(tx.QueryRow(ctx, query, args...))
		return err
	})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return Post{}, httpx.BadRequest("another post already uses this web address")
	}
	if err != nil {
		return Post{}, err
	}
	return p, nil
}

// DeletePost removes a post, published or not.
func (s *Store) DeletePost(ctx context.Context, id int64) error {
	return s.write(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM cms_posts WHERE id=$1`, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.NotFound("post not found")
		}
		return nil
	})
}

// uniqueTitle rejects a title another page or post already renders with.
func uniqueTitle(ctx context.Context, tx pgx.Tx, title string, skipPost int64, skipPage string) error {
	overrides := map[string]string{}
	rows, err := tx.Query(ctx, `SELECT key, title FROM cms_pages WHERE title <> ''`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var k, t string
		if err := rows.Scan(&k, &t); err != nil {
			return err
		}
		overrides[k] = t
	}
	if err := rows.Err(); err != nil {
		return err
	}
	taken := []string{"Page Not Found | RIDEX"}
	for _, p := range Pages {
		if p.Key == skipPage {
			continue
		}
		if t, ok := overrides[p.Key]; ok {
			taken = append(taken, t)
		} else {
			taken = append(taken, p.Title)
		}
	}
	posts, err := tx.Query(ctx, `SELECT title, seo_title FROM cms_posts WHERE id <> $1`, skipPost)
	if err != nil {
		return err
	}
	defer posts.Close()
	for posts.Next() {
		var t, seo string
		if err := posts.Scan(&t, &seo); err != nil {
			return err
		}
		taken = append(taken, postTitle(t, seo))
	}
	if err := posts.Err(); err != nil {
		return err
	}
	for _, t := range taken {
		if strings.EqualFold(t, title) {
			return httpx.BadRequest("another page already has the title \"" + title + "\"; give each page its own title")
		}
	}
	return nil
}

// SavePage stores the overrides of one page. Version 0 means never saved.
func (s *Store) SavePage(ctx context.Context, in PageSEO) (PageSEO, error) {
	p, err := normalizePage(in)
	if err != nil {
		return PageSEO{}, err
	}
	page, _ := pageByKey(p.Key)
	err = s.write(ctx, func(tx pgx.Tx) error {
		var version int
		err := tx.QueryRow(ctx, `SELECT version FROM cms_pages WHERE key=$1`, p.Key).Scan(&version)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if version != p.Version {
			return errStale
		}
		title := p.Title
		if title == "" {
			title = page.Title
		}
		if err := uniqueTitle(ctx, tx, title, 0, p.Key); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO cms_pages(key, title, description, noindex, schema_json)
			VALUES ($1,$2,$3,$4,$5)
			ON CONFLICT (key) DO UPDATE SET title=EXCLUDED.title, description=EXCLUDED.description,
			  noindex=EXCLUDED.noindex, schema_json=EXCLUDED.schema_json,
			  version=cms_pages.version+1, updated_at=now()
			RETURNING version`, p.Key, p.Title, p.Description, p.Noindex, p.Schema).Scan(&p.Version)
	})
	if err != nil {
		return PageSEO{}, err
	}
	return p, nil
}

// SaveRobots stores the robots rules. Version 0 means never saved.
func (s *Store) SaveRobots(ctx context.Context, in Robots) (Robots, error) {
	r, err := normalizeRobots(in)
	if err != nil {
		return Robots{}, err
	}
	raw, err := json.Marshal(Robots{Rules: r.Rules})
	if err != nil {
		return Robots{}, err
	}
	err = s.write(ctx, func(tx pgx.Tx) error {
		var version int
		err := tx.QueryRow(ctx, `SELECT version FROM cms_settings WHERE key='robots'`).Scan(&version)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if version != r.Version {
			return errStale
		}
		return tx.QueryRow(ctx, `
			INSERT INTO cms_settings(key, value) VALUES ('robots', $1)
			ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, version=cms_settings.version+1, updated_at=now()
			RETURNING version`, raw).Scan(&r.Version)
	})
	if err != nil {
		return Robots{}, err
	}
	return r, nil
}
