# Website CMS (admin.goridex.in)

Database-backed editor for the website. It runs inside the API process on its own
listener, `:8001`; the app API on `:8000` is separate. A failure of the CMS
listener is logged and the API keeps running. Code: `backend/internal/cms`,
schema: `005_cms.sql`.

## Server setup

nginx on the server proxies the pages of goridex.in, and all of
admin.goridex.in, to port 8001, which must be published on the loopback
interface only. `website/deploy/setup.sh` writes that config and checks the port.
It needs the site files and certificates of the earlier static website, and
changes neither.

### One-time cutover

`/opt/ridex-deploy/deploy.sh` resets the server checkout to `origin/main`, so
merge and push to `main` first. It also rewrites the port lines of
`docker-compose.yml` with `sed`; editing them on the server does not last. If
`setup.sh` reports that port 8001 is not published on 127.0.0.1, fix
`deploy.sh`.

1. On the server, create the templates folder and set it in `/opt/ridex/.env`
   (edit the file; keep one `SITE_DIR` line):

   ```sh
   sudo install -d -m 755 /var/lib/goridex/templates
   sudo nano /opt/ridex/.env    # SITE_DIR=/var/lib/goridex/templates
   ```

2. Deploy the backend:

   ```sh
   sudo bash /opt/ridex-deploy/deploy.sh
   cd /opt/ridex && sudo docker compose up -d --build api && sudo docker compose port api 8001
   ```

   The last command must print `127.0.0.1:8001`.

3. Create the account (also how to reset a lost password; it signs out every
   session):

   ```sh
   cd /opt/ridex && sudo docker compose exec api /app/cms admin
   ```

4. Upload from your PC (Git Bash, repository root). For `content`, use a fresh
   clone of the content repository if the old editor has published to it,
   otherwise `website/src/content`:

   ```sh
   (cd website && npm ci && npm run build)
   H=ubuntu@130.210.24.87
   ssh $H 'rm -rf goridex-site && mkdir -p goridex-site/assets goridex-site/templates goridex-site/content'
   scp -r website/dist/. $H:goridex-site/assets/
   scp -r website/dist/cms/. $H:goridex-site/templates/
   scp website/deploy/setup.sh scripts/backup.sh $H:goridex-site/
   scp -r website/src/content/. $H:goridex-site/content/    # or ../ridex-content/.
   ```

   `setup.sh` leaves `assets/cms` out of the web root.

5. On the server, import the content. The folder needs `blog/`, `seo/`,
   optionally `robots.json` and `uploads/`:

   ```sh
   cd /opt/ridex
   sudo docker compose exec api rm -rf /tmp/content
   sudo docker compose cp /home/ubuntu/goridex-site/content api:/tmp/content
   sudo docker compose exec api /app/cms import /tmp/content
   ```

   Existing posts, page settings and robots rules are skipped. WebP pictures
   must be converted to JPEG or PNG first. JPEGs are re-encoded without EXIF, so
   rotate any that rely on it.

6. Switch the website:

   ```sh
   sudo bash /home/ubuntu/goridex-site/setup.sh
   ```

   It changes nginx only after port 8001 answers 200 for every sitemap address.
   Then disable the publish workflow of the content repository: nginx no longer
   serves what it publishes.

### Later releases, rollback, backups

- New website build: repeat the upload (without `content`), then run `setup.sh`.
  If the API changed, deploy it first.
- `sudo bash /home/ubuntu/goridex-site/setup.sh rollback` returns to the static
  website and the old editor. Edits made in the CMS stay in the database but are
  not shown. Running `setup.sh` again switches back.
- A systemd timer (`goridex-backup.timer`) writes `pg_dump -Fc` and
  `storage/cms` archives to `/var/backups/goridex` (root only) every night and
  keeps 14 of each.

## Security model

Password only (no second factor), bcrypt cost 12, 5 attempts per IP per 15
minutes. Sessions: 2 h idle, 12 h absolute. Every POST must carry
`Origin: https://admin.goridex.in`.

## For the public site renderer

```go
store := cms.NewStore(pool)
posts, err := store.PublishedPosts(ctx)   // newest first, drafts excluded
post, err := store.PublishedPost(ctx, slug) // 404 *httpx.Error if absent or draft
body, headings, err := cms.Render(post.Body) // template.HTML; TOC = headings with Depth 2
seo, err := store.PageSEO(ctx, "home")     // blank fields keep the page's own text
robots, err := store.Robots(ctx)
```

- `cms.Pages` lists the fixed page keys, paths and default titles.
- A post's `<title>` is `SEOTitle`, else `Title + " | RIDEX"`; its description is
  `SEODescription`, else `Description`.
- `Schema` is `""` or a JSON array of JSON-LD nodes without `@context`, escaped
  so it can sit inside `<script type="application/ld+json">` (pass it as
  `json.RawMessage`, not as a string, when using `html/template`).
- Text fields are not HTML-escaped: render them through `html/template`.
- Robots: always emit a `*` group, add `Disallow: /api/` to every group and
  append the `Sitemap:` line.
- Sitemap: skip drafts and `Noindex` posts and pages.
- Pictures: serve `/uploads/<name>` from `cms.MediaDir(storageRoot)`.
