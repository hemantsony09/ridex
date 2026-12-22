#!/usr/bin/env bash
# Publishes the RideX website on the VPS (Ubuntu 24.04, nginx, certbot).
# Build on your PC, never on the server: cd website && npm ci && npm run build
# Upload the contents of website/dist/ and this file to /home/ubuntu/goridex-site, then run:
#   sudo bash /home/ubuntu/goridex-site/setup.sh
# Safe to re-run: the web root is made to mirror the upload (anything else in it
# is deleted), the nginx site file keeps certbot's TLS edits, the rest of the
# site config is rewritten in a snippet, and the goridex.in certificate is
# requested once DNS points here. Empty the upload directory before uploading.
set -euo pipefail

SRC=/home/ubuntu/goridex-site
DEST=/var/www/goridex.in
IP=130.210.24.87
PREVIEW=goridex.$IP.sslip.io
CONF=/etc/nginx/sites-available/goridex.in
SNIPPET=/etc/nginx/snippets/goridex.in.conf
# "zz-" makes nginx load this after the "ridex" site. ridex has no default_server
# on 443, so the first file loaded would otherwise take over the API's default host.
LINK=/etc/nginx/sites-enabled/zz-goridex.in

[ "$(id -u)" -eq 0 ] || { echo "Run as root: sudo bash $0" >&2; exit 1; }
command -v rsync >/dev/null || { echo "rsync is missing: apt-get install rsync" >&2; exit 1; }
# The sync below deletes files, so be sure both ends are what we think they are.
for f in index.html contact.html lead.js sitemap.xml; do
    [ -s "$SRC/$f" ] || { echo "No website build in $SRC ($f missing or empty)" >&2; exit 1; }
done
grep -q 'https://goridex.in/' "$SRC/sitemap.xml" || { echo "$SRC is not the goridex.in build" >&2; exit 1; }
for f in package.json signin.html signup.html account.html app.js; do
    [ ! -e "$SRC/$f" ] || { echo "$SRC has source or old files ($f). Empty it and upload website/dist/ again." >&2; exit 1; }
done
[ ! -L "$DEST" ] || { echo "$DEST is a symlink; refusing to sync into it" >&2; exit 1; }

install -d -m 755 "$DEST"
rsync -rt --delete-delay --delete-excluded --exclude=/setup.sh "$SRC"/ "$DEST"/
chown -R root:root "$DEST"
chmod -R u=rwX,go=rX "$DEST"

# Everything both server blocks share. Rewritten on every run.
snippet() {
    cat <<EOF
root $DEST;
index index.html;
error_page 404 /404.html;
client_max_body_size 64k;

add_header Content-Security-Policy "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" always;
add_header Strict-Transport-Security "max-age=31536000" always;
add_header X-Content-Type-Options "nosniff" always;

location / {
    try_files \$uri \$uri/ =404;
}

# Pages of the removed website login.
location ~ ^/(signin|signup|account)\.html\$ {
    return 301 /;
}

# The only API route the website uses. The API sends its own nosniff and CSP;
# declaring add_header here stops the server-level ones from being inherited.
location = /api/v1/leads {
    add_header Strict-Transport-Security "max-age=31536000" always;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_pass http://127.0.0.1:8000;
}
EOF
}

# site_block <server names> [extra header directive]
site_block() {
    cat <<EOF

server {
    listen 80;
    listen [::]:80;
    server_name $1;
    include $SNIPPET;
    ${2:-}
}
EOF
}

# Moves a site file written by an earlier version of this script over to the
# snippet, leaving certbot's lines and the preview's X-Robots-Tag in place.
migrate() {
    awk -v root="root $DEST;" -v inc="include $SNIPPET;" '
        skip { if ($0 ~ /^[[:space:]]*}[[:space:]]*$/) skip = 0; next }
        /^[[:space:]]*location [^{]*[{][[:space:]]*$/ { skip = 1; next }
        index($0, root) { sub(/root .*/, inc); print; next }
        /^[[:space:]]*(index|error_page|client_max_body_size|proxy_set_header|limit_req_zone) / { next }
        /^[[:space:]]*add_header (Content-Security-Policy|Strict-Transport-Security|X-Content-Type-Options) / { next }
        /^[[:space:]]*# (The API sends|server-level ones|Covers login)/ { next }
        { print }
    ' "$1"
}

backup=$(mktemp -d)
trap 'rm -rf "$backup"' EXIT
[ ! -f "$CONF" ] || cp -p "$CONF" "$backup/conf"
[ ! -f "$SNIPPET" ] || cp -p "$SNIPPET" "$backup/snippet"

# Puts back what was there before, so a live site is never left broken.
restore() {
    if [ -f "$backup/snippet" ]; then cp -p "$backup/snippet" "$SNIPPET"; else rm -f "$SNIPPET"; fi
    if [ -f "$backup/conf" ]; then cp -p "$backup/conf" "$CONF"; else rm -f "$CONF" "$LINK"; fi
}

install -d -m 755 "${SNIPPET%/*}"
snippet > "$SNIPPET"
if [ ! -f "$CONF" ]; then
    {
        site_block "$PREVIEW" 'add_header X-Robots-Tag "noindex" always;'
        site_block "goridex.in www.goridex.in"
    } > "$CONF"
elif ! grep -qF "include $SNIPPET;" "$CONF"; then
    migrate "$backup/conf" > "$CONF"
    grep -qF "include $SNIPPET;" "$CONF" || { restore; echo "Unrecognised $CONF; left unchanged." >&2; exit 1; }
fi
ln -sfn "$CONF" "$LINK"

if ! nginx -t; then
    restore
    echo "nginx config test failed; previous config restored." >&2
    exit 1
fi
systemctl reload nginx

# Uses the Let's Encrypt account already registered on this server.
issue() {
    local name=$1
    shift
    certbot --nginx --non-interactive --redirect --keep-until-expiring --expand --cert-name "$name" "$@"
}

issue "$PREVIEW" -d "$PREVIEW"
echo "Preview: https://$PREVIEW"

# True only if every address the name resolves to is this server.
points_here() {
    local ips
    ips=$(getent ahosts "$1" | awk '{print $1}' | sort -u) || return 1
    [ "$ips" = "$IP" ]
}

domains=()
for d in goridex.in www.goridex.in; do
    if points_here "$d"; then
        domains+=(-d "$d")
    else
        echo "$d does not resolve to $IP yet; skipped. Re-run this script later."
    fi
done

if [ "${#domains[@]}" -gt 0 ]; then
    issue goridex.in "${domains[@]}"
    echo "Certificate installed for:${domains[*]//-d/}"
fi
