#!/usr/bin/env bash
# Points goridex.in and admin.goridex.in at the website CMS (the API container, port 8001).
# Upload to /home/ubuntu/goridex-site (empty it first); see docs/cms.md:
#   setup.sh  backup.sh (from scripts/)  assets/ (website/dist without cms/)  templates/ (website/dist/cms)
#   sudo bash /home/ubuntu/goridex-site/setup.sh            publish and switch; safe to re-run
#   sudo bash /home/ubuntu/goridex-site/setup.sh rollback   back to the static website and old editor
# It rewrites only the two snippets the site files already include, plus one conf.d file.
# The site files, with certbot's TLS lines, and every other site on this server are not touched.
set -euo pipefail
umask 022

SRC=/home/ubuntu/goridex-site
APP=/opt/ridex
SITE_DIR=/var/lib/goridex/templates
WEB=/var/www/goridex.in-assets
OLD=/var/www/goridex.in # the static website; left as it is, for rollback
STATE=/var/lib/goridex/rollback
PREVIEW=goridex.130.210.24.87.sslip.io
CONF=/etc/nginx/sites-available/goridex.in
ADMIN_CONF=/etc/nginx/sites-available/admin.goridex.in
SNIPPET=/etc/nginx/snippets/goridex.in.conf
ADMIN_SNIPPET=/etc/nginx/snippets/admin.goridex.in.conf
HTTP_CONF=/etc/nginx/conf.d/goridex.conf
NGINX_FILES=("$SNIPPET" "$ADMIN_SNIPPET" "$HTTP_CONF")
CMS=http://127.0.0.1:8001

die() { echo "setup: $*" >&2; exit 1; }
save_nginx() {
    local f
    rm -rf "$1"
    install -d -m 700 "$1"
    for f in "${NGINX_FILES[@]}"; do [ ! -f "$f" ] || cp -p "$f" "$1/"; done
}
load_nginx() {
    local f
    for f in "${NGINX_FILES[@]}"; do
        if [ -f "$1/${f##*/}" ]; then cp -p "$1/${f##*/}" "$f"; else rm -f "$f"; fi
    done
}
reload_nginx() { nginx -t && systemctl reload nginx; }
switch_assets() {
    ln -sfn "$1" "$WEB/.next"
    mv -T "$WEB/.next" "$WEB/current"
}

[ "$(id -u)" -eq 0 ] || die "run as root: sudo bash $0 [rollback]"
mode=${1-}
[ -z "$mode" ] || [ "$mode" = rollback ] || die "usage: sudo bash $0 [rollback]"

tmp=$(mktemp -d)
new= previous= templates= nginx= done=
# Undoes a run that did not finish, so the live website stays as it was.
cleanup() {
    set +e
    if [ -z "$done" ]; then
        [ -z "$nginx" ] || { load_nginx "$tmp/nginx"; reload_nginx; echo "Previous nginx config restored." >&2; }
        [ -z "$templates" ] || rsync -rt --delete "$tmp/templates/" "$SITE_DIR/"
        if [ -n "$new" ]; then
            if [ -n "$previous" ]; then switch_assets "$previous"; else rm -f "$WEB/current"; fi
            rm -rf "$new"
        fi
    fi
    rm -rf "$tmp"
}
trap cleanup EXIT

if [ "$mode" = rollback ]; then
    [ -f "$STATE/${SNIPPET##*/}" ] || die "nothing to roll back to"
    [ -s "$OLD/current/index.html" ] || die "the static website in $OLD/current is gone"
    save_nginx "$tmp/nginx"
    nginx=1
    load_nginx "$STATE"
    reload_nginx || die "the old nginx config does not load"
    done=1
    echo "Rolled back: goridex.in serves $OLD/current, admin.goridex.in the old editor."
    exit 0
fi

# ---- checks, before anything changes ----

for c in rsync curl docker nginx; do command -v "$c" >/dev/null || die "$c is missing"; done
for f in backup.sh assets/404.html templates/pages.json; do
    [ -s "$SRC/$f" ] || die "incomplete upload: $SRC/$f is missing or empty"
done
grep -qF "include $SNIPPET;" "$CONF" 2>/dev/null || die "$CONF does not include $SNIPPET"
grep -qF "include $ADMIN_SNIPPET;" "$ADMIN_CONF" 2>/dev/null || die "$ADMIN_CONF does not include $ADMIN_SNIPPET"
grep -qF 'X-Robots-Tag "noindex"' "$CONF" || die "$CONF no longer marks the preview noindex"
grep -qE "^SITE_DIR=$SITE_DIR"$'\r?$' "$APP/.env" 2>/dev/null ||
    die "add this line to $APP/.env (and remove other SITE_DIR lines), then recreate the api container: SITE_DIR=$SITE_DIR"
cid=$(docker compose --project-directory "$APP" ps -q api)
[ -n "$cid" ] || die "the api container is not running"
# deploy.sh rewrites the port lines of docker-compose.yml, so look at what is really published.
published=$(docker compose --project-directory "$APP" port api 8001) || published=
[ "$published" = 127.0.0.1:8001 ] ||
    die "port 8001 of the api container must be published on 127.0.0.1 only, not '$published'; check deploy.sh"
mounted=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/site"}}{{.Source}}{{end}}{{end}}' "$cid")
[ "$mounted" = "$SITE_DIR" ] ||
    die "the api container mounts '$mounted' on /site, not $SITE_DIR. Run: cd $APP && docker compose up -d api"

# ---- files ----

install -d -m 755 "$WEB" "$WEB/releases" "$SITE_DIR"
[ ! -L "$WEB/current" ] || previous=$(readlink "$WEB/current")
new=$WEB/releases/$(date -u +%Y%m%d%H%M%S%N)
install -d -m 755 "$new/_astro"
# Cached pages still ask for the files of earlier builds, so carry them over.
from=$OLD/current
[ -z "$previous" ] || from=$WEB/$previous
[ ! -d "$from/_astro" ] || rsync -rt "$from/_astro/" "$new/_astro/"
rsync -rt --exclude=/cms "$SRC/assets/" "$new/"
chmod -R u=rwX,go=rX "$new"
switch_assets "releases/${new##*/}"

# The folder itself is bind-mounted into the container: sync into it, never replace it.
install -d "$tmp/templates"
rsync -rt "$SITE_DIR/" "$tmp/templates/"
templates=1
rsync -rt --delay-updates --delete-delay "$SRC/templates/" "$SITE_DIR/"
chmod -R u=rwX,go=rX "$SITE_DIR"

# ---- the CMS must serve the whole website before nginx points at it ----

# The running server keeps the last good templates, so load the new ones separately.
docker compose --project-directory "$APP" exec -T api /app/cms render /tmp/goridex-check ||
    die "the api container cannot render the new templates"

expect_200() { # host path
    local code
    code=$(curl -s -o /dev/null --max-time 20 -w '%{http_code}' -H "Host: $1" "$CMS$2") || true
    [ "$code" = 200 ] || die "$1$2 answered $code on $CMS; the live website is unchanged"
}
paths() { grep -o '<loc>https://goridex\.in/[^<]*</loc>' "$1" | sed 's|<loc>https://goridex\.in||; s|</loc>||'; }

curl -fsS --max-time 20 -H 'Host: goridex.in' "$CMS/sitemap.xml" >"$tmp/sitemap.xml" ||
    die "no sitemap from $CMS; the live website is unchanged"
paths "$tmp/sitemap.xml" >"$tmp/paths" || die "the sitemap from $CMS is empty"
static=
grep -qF 127.0.0.1:8001 "$SNIPPET" || static=1
# On the first switch, every page of the static website must exist too (was the content imported?).
if [ -n "$static" ] && [ -f "$OLD/current/sitemap.xml" ]; then
    paths "$OLD/current/sitemap.xml" >>"$tmp/paths" || die "cannot read $OLD/current/sitemap.xml"
fi
while read -r p; do expect_200 goridex.in "$p"; done < <(sort -u "$tmp/paths")
expect_200 goridex.in /robots.txt
expect_200 admin.goridex.in /login

# ---- nginx ----

http_conf() {
    cat <<EOF
# Written by goridex setup.sh. Used by the goridex.in and admin.goridex.in snippets only.
proxy_cache_path /var/cache/nginx/goridex levels=1:2 keys_zone=goridex:5m max_size=200m inactive=7d;

# The preview address shows the goridex.in website.
map \$host \$goridex_host {
    default \$host;
    "$PREVIEW" goridex.in;
}

# Only POSTs to the login are limited; an empty key is not counted.
map \$request_method \$goridex_login_key {
    POST \$binary_remote_addr;
    default "";
}
limit_req_zone \$goridex_login_key zone=goridex_login:1m rate=10r/m;

# Per visitor, on the pages the CMS renders.
limit_req_zone \$binary_remote_addr zone=goridex_pages:5m rate=10r/s;
limit_conn_zone \$binary_remote_addr zone=goridex_conn:5m;
EOF
}

# Everything both goridex.in server blocks share.
snippet() {
    cat <<EOF
root $WEB/current;
error_page 404 /404.html;
client_max_body_size 64k;

add_header Content-Security-Policy "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" always;
add_header Strict-Transport-Security "max-age=31536000" always;
add_header X-Content-Type-Options "nosniff" always;

# Old addresses, in this order. They test \$request_uri (what the visitor asked for),
# so the files nginx picks internally never redirect again. A Location starting
# with / gets this host put in front, so these cannot send visitors elsewhere.
# Pages of the removed website login.
if (\$request_uri ~ ^/+(signin|signup|account)\.html(\?.*)?\$) {
    return 301 /;
}
# /index.html and /x/index.html
if (\$request_uri ~ ^/+index\.html(\?.*)?\$) {
    return 301 /\$1;
}
if (\$request_uri ~ ^/*(/[^?]*?)/+index\.html(\?.*)?\$) {
    return 301 \$1\$2;
}
# /x.html
if (\$request_uri ~ ^/*(/[^?]*)\.html(\?.*)?\$) {
    return 301 \$1\$2;
}
# /x/
if (\$request_uri ~ ^/*(/[^?]*[^/?])/+(\?.*)?\$) {
    return 301 \$1\$2;
}

# Hidden files are never served (certificate checks under .well-known still are).
location ~ /\.(?!well-known) {
    return 404;
}

# Pages the CMS renders.
location ~ ^/(|features|features/.*|blog|blog/.*|contact|privacy|terms|robots\.txt|sitemap\.xml|uploads/.*)\$ {
    proxy_pass $CMS;
    proxy_set_header Host \$goridex_host;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-For \$remote_addr;
    limit_req zone=goridex_pages burst=40 nodelay;
    limit_req_status 429;
    limit_conn goridex_conn 30;
    limit_conn_status 429;
    # The server-level add_header lines above send these.
    proxy_hide_header Content-Security-Policy;
    proxy_hide_header Strict-Transport-Security;
    proxy_hide_header X-Content-Type-Options;
    # Kept briefly here (browsers still revalidate), and served stale while the API is down.
    proxy_cache goridex;
    proxy_cache_key \$goridex_host\$request_uri;
    proxy_ignore_headers Cache-Control Expires;
    proxy_cache_valid 200 30s;
    proxy_cache_lock on;
    proxy_cache_background_update on;
    proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
}

# Every other file of the build.
location / {
    try_files \$uri \$uri.html \$uri/index.html =404;
}

# The only API route the website uses. The API sends its own nosniff and CSP;
# declaring add_header here stops the server-level ones from being inherited.
location = /api/v1/leads {
    add_header Strict-Transport-Security "max-age=31536000" always;
    proxy_set_header Host \$goridex_host;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_pass http://127.0.0.1:8000;
}
EOF
}

# The CMS sends its own security headers.
admin_snippet() {
    cat <<EOF
client_max_body_size 6m;

location / {
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_pass $CMS;
}
location = /login {
    limit_req zone=goridex_login burst=5 nodelay;
    limit_req_status 429;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_pass $CMS;
}
EOF
}

save_nginx "$tmp/nginx"
# Keep the last config that did not use the CMS: that is what rollback returns to.
[ -z "$static" ] || save_nginx "$STATE"
install -d -m 755 /var/cache/nginx
nginx=1
http_conf >"$HTTP_CONF"
snippet >"$SNIPPET"
admin_snippet >"$ADMIN_SNIPPET"
reload_nginx || die "the new nginx config does not load"
done=1

# Names are times, so the oldest come first.
find "$WEB/releases" -mindepth 1 -maxdepth 1 -type d | sort | head -n -5 | xargs -r rm -rf --

# ---- nightly backup ----

# sed: a copy made on Windows may have CRLF line endings.
sed 's/\r$//' "$SRC/backup.sh" >/usr/local/sbin/goridex-backup
chmod 700 /usr/local/sbin/goridex-backup
cat >/etc/systemd/system/goridex-backup.service <<EOF
[Unit]
Description=Back up the RideX database and website pictures
After=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/goridex-backup
EOF
cat >/etc/systemd/system/goridex-backup.timer <<EOF
[Unit]
Description=Nightly RideX backup

[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now goridex-backup.timer
echo "goridex.in and admin.goridex.in are served by the CMS."
systemctl start goridex-backup.service ||
    die "the website is switched, but the first backup failed: journalctl -u goridex-backup"
echo "Backup written to /var/backups/goridex."
