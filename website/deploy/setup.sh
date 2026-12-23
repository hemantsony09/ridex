#!/usr/bin/env bash
# Sets up goridex.in and its editor, admin.goridex.in, on the VPS (Ubuntu 24.04, nginx, certbot).
# Build on your PC, never on the server: cd website && npm ci && npm run build
# Upload to /home/ubuntu/goridex-site (empty it first):
#   setup.sh  receive.sh  site/ (contents of website/dist)  admin/ (contents of website/admin/dist)
# and the publishing key's PUBLIC half, then run:
#   sudo bash /home/ubuntu/goridex-site/setup.sh /home/ubuntu/goridex-site/deploy.pub
# The key file is needed on the first run only (or to replace the key).
# Safe to re-run: site/ seeds the website once and never overwrites what was published
# since; the editor files and configs are refreshed, certbot's TLS edits are kept, and
# certificates are requested once DNS points here.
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
ADMIN=admin.goridex.in
ADMIN_DEST=/var/www/$ADMIN
ADMIN_CONF=/etc/nginx/sites-available/$ADMIN
ADMIN_SNIPPET=/etc/nginx/snippets/$ADMIN.conf
ADMIN_LINK=/etc/nginx/sites-enabled/zz-$ADMIN
# This user's SSH key publishes the website and can do nothing else (see receive.sh).
PUBLISHER=ridexweb
RECEIVE=/usr/local/bin/ridexweb-receive
KEYS=/home/$PUBLISHER/.ssh/authorized_keys
KEY_FILE=${1-}

[ "$(id -u)" -eq 0 ] || { echo "Run as root: sudo bash $0 [public key file]" >&2; exit 1; }
command -v rsync >/dev/null || { echo "rsync is missing: apt-get install rsync" >&2; exit 1; }
# The syncs below delete files, so be sure both ends are what we think they are.
for f in receive.sh admin/index.html admin/config.yml admin/vendor/sveltia-cms.js; do
    [ -s "$SRC/$f" ] || { echo "Incomplete upload: $SRC/$f is missing or empty" >&2; exit 1; }
done
for d in "$DEST" "$DEST/releases" "$ADMIN_DEST"; do
    [ ! -L "$d" ] || { echo "$d is a symlink; refusing to sync into it" >&2; exit 1; }
done
[ ! -e "$DEST/current" ] || [ -L "$DEST/current" ] || { echo "$DEST/current is not a symlink" >&2; exit 1; }
if [ ! -L "$DEST/current" ]; then
    for f in index.html contact.html lead.js sitemap.xml; do
        [ -s "$SRC/site/$f" ] || { echo "No website build in $SRC/site ($f missing or empty)" >&2; exit 1; }
    done
    grep -q 'https://goridex.in/' "$SRC/site/sitemap.xml" || { echo "$SRC/site is not the goridex.in build" >&2; exit 1; }
    for f in package.json signin.html signup.html account.html app.js; do
        [ ! -e "$SRC/site/$f" ] || { echo "$SRC/site has source or old files ($f). Empty it and upload website/dist/ again." >&2; exit 1; }
    done
fi
key=
if [ -n "$KEY_FILE" ]; then
    # Exactly one public key without options; never a private key.
    key=$(tr -d '\r' <"$KEY_FILE")
    pattern='^(ssh-ed25519|ssh-rsa|ecdsa-sha2-[a-z0-9-]+) [A-Za-z0-9+/=]+( .*)?$'
    [[ $key != *$'\n'* && $key =~ $pattern ]] && ssh-keygen -l -f "$KEY_FILE" >/dev/null ||
        { echo "$KEY_FILE is not a single SSH public key" >&2; exit 1; }
elif [ ! -s "$KEYS" ]; then
    echo "First run: sudo bash $0 <public key file>" >&2
    exit 1
fi

id -u "$PUBLISHER" >/dev/null 2>&1 ||
    useradd --system --user-group --no-create-home --home-dir "/home/$PUBLISHER" --shell /bin/bash "$PUBLISHER"
# Root owns the login files, so the publishing key cannot change what it is allowed to do.
install -d -m 755 -o root -g root "/home/$PUBLISHER" "${KEYS%/*}"
# The forced command runs through bash, so remove start-up files an earlier run copied in for this user.
rm -f "/home/$PUBLISHER"/.{bashrc,bash_profile,bash_login,bash_logout,profile}
if [ -n "$key" ]; then
    printf 'restrict,command="%s" %s\n' "$RECEIVE" "$key" >"$KEYS"
    chown root:root "$KEYS"
    chmod 644 "$KEYS"
fi
# sed: a copy made on Windows may have CRLF line endings.
sed 's/\r$//' "$SRC/receive.sh" >"$RECEIVE"
chown root:root "$RECEIVE"
chmod 755 "$RECEIVE"

install -d -m 755 -o "$PUBLISHER" -g "$PUBLISHER" "$DEST" "$DEST/releases"
if [ ! -L "$DEST/current" ]; then
    seed=$(date -u +%Y%m%d%H%M%S%N)
    install -d -m 755 "$DEST/releases/$seed"
    rsync -rt "$SRC/site/" "$DEST/releases/$seed/"
    chown -R "$PUBLISHER:$PUBLISHER" "$DEST/releases/$seed"
    chmod -R u=rwX,go=rX "$DEST/releases/$seed"
    ln -s "releases/$seed" "$DEST/current"
    chown -h "$PUBLISHER:$PUBLISHER" "$DEST/current"
else
    echo "Website already published; $SRC/site was not copied."
fi

install -d -m 755 "$ADMIN_DEST"
rsync -rt --delete-delay "$SRC/admin/" "$ADMIN_DEST/"
chown -R root:root "$ADMIN_DEST"
chmod -R u=rwX,go=rX "$ADMIN_DEST"

# Everything both server blocks share. Rewritten on every run.
snippet() {
    cat <<EOF
root $DEST/current;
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

# /x is served from x.html, also when a folder x/ exists; / from index.html.
# No \$uri/: nginx would redirect folders to /x/, which redirects back.
location / {
    try_files \$uri \$uri.html \$uri/index.html =404;
}

# Hidden files are never served (certificate checks under .well-known still are).
location ~ /\.(?!well-known) {
    return 404;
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

# The editor talks only to this host and the GitHub API, and injects its styles at runtime.
# nginx 1.24 has no MIME type for .mjs or .yml.
admin_snippet() {
    cat <<EOF
root $ADMIN_DEST;
index index.html;

add_header Content-Security-Policy "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob: data: https://avatars.githubusercontent.com; media-src blob:; connect-src 'self' blob: data: https://api.github.com; manifest-src blob:; worker-src 'self' blob:; frame-src blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" always;
add_header Strict-Transport-Security "max-age=31536000" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "no-referrer" always;
add_header X-Robots-Tag "noindex, nofollow" always;
add_header Cache-Control "no-cache" always;

location / {
    try_files \$uri \$uri/ =404;
}
location ~ \.mjs\$ {
    types {}
    default_type text/javascript;
}
location = /config.yml {
    types {}
    default_type application/yaml;
}
EOF
}

# site_block <server names> [extra header directive] [snippet]
site_block() {
    cat <<EOF

server {
    listen 80;
    listen [::]:80;
    server_name $1;
    include ${3:-$SNIPPET};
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

# True only if every address the name resolves to is this server.
points_here() {
    local ips
    ips=$(getent ahosts "$1" | awk '{print $1}' | sort -u) || return 1
    [ "$ips" = "$IP" ]
}

backup=$(mktemp -d)
trap 'rm -rf "$backup"' EXIT
[ ! -f "$CONF" ] || cp -p "$CONF" "$backup/conf"
[ ! -f "$SNIPPET" ] || cp -p "$SNIPPET" "$backup/snippet"
[ ! -f "$ADMIN_CONF" ] || cp -p "$ADMIN_CONF" "$backup/admin-conf"
[ ! -f "$ADMIN_SNIPPET" ] || cp -p "$ADMIN_SNIPPET" "$backup/admin-snippet"

# Puts back what was there before, so a live site is never left broken.
restore() {
    if [ -f "$backup/snippet" ]; then cp -p "$backup/snippet" "$SNIPPET"; else rm -f "$SNIPPET"; fi
    if [ -f "$backup/conf" ]; then cp -p "$backup/conf" "$CONF"; else rm -f "$CONF" "$LINK"; fi
    if [ -f "$backup/admin-snippet" ]; then cp -p "$backup/admin-snippet" "$ADMIN_SNIPPET"; else rm -f "$ADMIN_SNIPPET"; fi
    if [ -f "$backup/admin-conf" ]; then cp -p "$backup/admin-conf" "$ADMIN_CONF"; else rm -f "$ADMIN_CONF" "$ADMIN_LINK"; fi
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

admin_snippet > "$ADMIN_SNIPPET"
if [ ! -f "$ADMIN_CONF" ] && points_here "$ADMIN"; then
    site_block "$ADMIN" "" "$ADMIN_SNIPPET" > "$ADMIN_CONF"
fi
[ ! -f "$ADMIN_CONF" ] || ln -sfn "$ADMIN_CONF" "$ADMIN_LINK"

if ! nginx -t; then
    restore
    echo "nginx config test failed; previous config restored." >&2
    exit 1
fi
systemctl reload nginx
# Remove the files of the old flat web root; nginx now serves current/.
find "$DEST" -mindepth 1 -maxdepth 1 ! -name releases ! -name current ! -name '.*' -exec rm -rf -- {} +

# Uses the Let's Encrypt account already registered on this server.
issue() {
    local name=$1
    shift
    certbot --nginx --non-interactive --redirect --keep-until-expiring --expand --cert-name "$name" "$@"
}

issue "$PREVIEW" -d "$PREVIEW"
echo "Preview: https://$PREVIEW"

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

if points_here "$ADMIN"; then
    if ! issue "$ADMIN" -d "$ADMIN"; then
        # Never leave the editor, where a token is typed, on plain HTTP.
        if [ ! -f "$backup/admin-conf" ]; then
            rm -f "$ADMIN_LINK" "$ADMIN_CONF"
            systemctl reload nginx
        fi
        echo "No certificate for $ADMIN; fix the error above and re-run." >&2
        exit 1
    fi
    echo "Editor: https://$ADMIN"
else
    echo "$ADMIN does not resolve to $IP yet; skipped. Re-run this script later."
fi

echo "Value for the DEPLOY_KNOWN_HOSTS secret:"
echo "$IP $(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
