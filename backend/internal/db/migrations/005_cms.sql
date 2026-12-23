-- Website CMS (admin.goridex.in). Additive only. 004 is reserved.
CREATE TABLE IF NOT EXISTS cms_admin (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  password_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cms_sessions (
  id_hash TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cms_posts (
  id BIGSERIAL PRIMARY KEY,
  slug VARCHAR(100) NOT NULL UNIQUE,
  title VARCHAR(200) NOT NULL,
  description VARCHAR(500) NOT NULL,
  tag VARCHAR(40) NOT NULL,
  body_md TEXT NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_on DATE NOT NULL,
  updated_on DATE,
  position INTEGER,
  cover VARCHAR(200) NOT NULL DEFAULT '',
  cover_alt VARCHAR(300) NOT NULL DEFAULT '',
  seo_title VARCHAR(200) NOT NULL DEFAULT '',
  seo_description VARCHAR(500) NOT NULL DEFAULT '',
  noindex BOOLEAN NOT NULL DEFAULT false,
  schema_json TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  first_published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_cms_posts_status_published ON cms_posts (status, published_on DESC);

CREATE TABLE IF NOT EXISTS cms_pages (
  key VARCHAR(60) PRIMARY KEY,
  title VARCHAR(200) NOT NULL DEFAULT '',
  description VARCHAR(500) NOT NULL DEFAULT '',
  noindex BOOLEAN NOT NULL DEFAULT false,
  schema_json TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cms_settings (
  key VARCHAR(40) PRIMARY KEY,
  value JSONB NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cms_images (
  name VARCHAR(80) PRIMARY KEY,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
