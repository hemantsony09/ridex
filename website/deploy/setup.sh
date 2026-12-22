#!/usr/bin/env bash
# Publishes the RideX website on the VPS (Ubuntu 24.04, nginx, certbot).
# Upload website/ (without tests/) and this file to /home/ubuntu/goridex-site, then run:
#   sudo bash /home/ubuntu/goridex-site/setup.sh
# Safe to re-run: it refreshes the files, keeps the nginx config (and certbot's
# TLS edits to it) and requests the goridex.in certificate once DNS points here.
set -euo pipefail

SRC=/home/ubuntu/goridex-site
DEST=/var/www/goridex.in
IP=130.210.24.87
PREVIEW=goridex.$IP.sslip.io
CONF=/etc/nginx/sites-available/goridex.in
# "zz-" makes nginx load this after the "ridex" site. ridex has no default_server
# on 443, so the first file loaded would otherwise take over the API's default host.
LINK=/etc/nginx/sites-enabled/zz-goridex.in

[ "$(id -u)" -eq 0 ] || { echo "Run as root: sudo bash $0" >&2; exit 1; }
[ -f "$SRC/index.html" ] || { echo "No website files in $SRC" >&2; exit 1; }

install -d -m 755 "$DEST"
cp -r "$SRC"/. "$DEST"/
rm -rf "$DEST/tests" "$DEST/deploy" "$DEST/setup.sh"
chown -R root:root "$DEST"
chmod -R u=rwX,go=rX "$DEST"

# site_block <server names> [extra header directive]
site_block() {
    cat <<EOF

server {
    listen 80;
    listen [::]:80;
    server_name $1;

    root $DEST;
    index index.html;
    error_page 404 /404.html;
    client_max_body_size 64k;

    add_header Content-Security-Policy "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" always;
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-Content-Type-Options "nosniff" always;
    ${2:-}

    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-For \$remote_addr;

    location / {
        try_files \$uri \$uri/ =404;
    }

    # The API sends its own nosniff and CSP. Declaring add_header here stops the
    # server-level ones from being inherited, so they are not duplicated.
    location /api/ {
        add_header Strict-Transport-Security "max-age=31536000" always;
        ${2:-}
        proxy_pass http://127.0.0.1:8000;
    }

    # Covers login, register, refresh and logout.
    location /api/v1/auth/ {
        limit_req zone=goridex_auth burst=20 nodelay;
        limit_req_status 429;
        add_header Strict-Transport-Security "max-age=31536000" always;
        ${2:-}
        proxy_pass http://127.0.0.1:8000;
    }
}
EOF
}

created=0
if [ ! -f "$CONF" ]; then
    created=1
    {
        echo 'limit_req_zone $binary_remote_addr zone=goridex_auth:10m rate=30r/m;'
        site_block "$PREVIEW" 'add_header X-Robots-Tag "noindex" always;'
        site_block "goridex.in www.goridex.in"
    } > "$CONF"
fi
ln -sfn "$CONF" "$LINK"

if ! nginx -t; then
    rm -f "$LINK"
    [ "$created" -eq 1 ] && rm -f "$CONF"
    echo "nginx config test failed; goridex.in left disabled." >&2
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
