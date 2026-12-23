# Website CMS (admin.goridex.in)

Database-backed editor for the website. It runs inside the API process on its own
listener, `:8001`; the app API on `:8000` is separate. A failure of the CMS
listener is logged and the API keeps running. Code: `backend/internal/cms`,
schema: `005_cms.sql`.

## Server setup

1. Publish the port on the loopback interface only, in `docker-compose.yml`
   under `api.ports`:

   ```yaml
   - "127.0.0.1:8001:8001"
   ```

2. nginx for `admin.goridex.in` (with TLS):

   ```nginx
   client_max_body_size 6m;
   location / {
       proxy_pass http://127.0.0.1:8001;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
   }
   ```

   Do not add other CSP or Referrer-Policy headers; the app sends its own.
   Requests with any other Host get 404.

3. Create the account (also how to reset a lost password; it signs out every session):

   ```sh
   docker compose exec api /app/cms admin
   ```

4. Import the current content. The folder needs `blog/`, `seo/`, optionally
   `robots.json` and `uploads/`: use a checkout of the content repository if it
   is newer than `website/src/content`. From the repository root:

   ```sh
   docker compose cp website/src/content api:/tmp/content
   docker compose cp website/public/uploads api:/tmp/content/uploads  # if it exists
   docker compose exec api /app/cms import /tmp/content
   ```

   Existing posts, page settings and robots rules are skipped. WebP pictures
   must be converted to JPEG or PNG first. JPEGs are re-encoded without EXIF, so
   rotate any that rely on it.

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
  append the `Sitemap:` line, as `website/src/pages/robots.txt.js` does.
- Sitemap: skip drafts and `Noindex` posts and pages.
- Pictures: serve `/uploads/<name>` from `cms.MediaDir(storageRoot)`.
