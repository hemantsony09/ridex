#!/usr/bin/env bash
# Forced command of the publishing SSH key (user ridexweb). It can do two things:
#   publish   read a .tar.gz of website/dist from stdin and make it the live website
#   rollback  go back to the previous release
# Part of the static website that `setup.sh rollback` returns to; installed on the server
# as /usr/local/bin/ridexweb-receive.
set -euo pipefail
export LC_ALL=C
umask 022

# The overrides are for tests; an SSH client cannot set them.
BASE=${RIDEXWEB_ROOT:-/var/www/goridex.in}
MAX=${RIDEXWEB_MAX:-104857600} # bytes, for the upload and again for its unpacked size
MAX_ENTRIES=${RIDEXWEB_MAX_ENTRIES:-2000} # files and folders in one release
RELEASES=$BASE/releases
KEEP=5

die() { echo "receive: $*" >&2; exit 1; }

cmd=${SSH_ORIGINAL_COMMAND-${1-}}
case $cmd in
    publish | rollback) ;;
    *) die "only publish and rollback are allowed" ;;
esac

if command -v flock >/dev/null; then
    exec 9>"$BASE/.lock"
    flock 9
fi

# Release folders are named by time, so the glob lists them oldest first.
releases() {
    local d
    for d in "$RELEASES"/[0-9]*/; do
        [ ! -d "$d" ] || basename "$d"
    done
}

# Atomic: visitors see either the old release or the new one.
switch() {
    ln -sfn "releases/$1" "$BASE/.next"
    mv -T "$BASE/.next" "$BASE/current"
}

current=
[ ! -L "$BASE/current" ] || current=$(basename "$(readlink "$BASE/current")")

if [ "$cmd" = rollback ]; then
    previous=
    for r in $(releases); do
        [[ $r < $current ]] && previous=$r
    done
    [ -n "$previous" ] || die "there is no previous release"
    switch "$previous"
    # Drop the abandoned release, so a later rollback cannot return to it.
    rm -rf "$RELEASES/${current:?}"
    echo "Rolled back to $previous"
    exit 0
fi

tmp=$(mktemp -d "$BASE/.incoming.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
archive=$tmp/site.tar.gz

head -c $((MAX + 1)) >"$archive"
[ "$(wc -c <"$archive")" -le "$MAX" ] || die "the archive is too large"
unpacked=$({ gzip -dc "$archive" 2>/dev/null || true; } | head -c $((MAX + 1)) | wc -c)
[ "$unpacked" -le "$MAX" ] || die "the unpacked archive is too large"

# Listings go to files: in a pipe an early grep exit would hide a match behind pipefail.
tar -P -tzf "$archive" >"$tmp/names" || die "not a valid .tar.gz"
tar -P -tvzf "$archive" >"$tmp/list" || die "not a valid .tar.gz"
[ "$(wc -l <"$tmp/names")" -le "$MAX_ENTRIES" ] || die "the archive has too many entries"
! grep -qE '^/|(^|/)\.\.(/|$)' "$tmp/names" || die "absolute paths and .. are not allowed"
! grep -qv '^[-d]' "$tmp/list" || die "links and special files are not allowed"

mkdir "$tmp/site"
tar -xzf "$archive" -C "$tmp/site" --no-same-owner --no-same-permissions
[ -z "$(find "$tmp/site" ! -type f ! -type d)" ] || die "links and special files are not allowed"

for f in index.html sitemap.xml robots.txt; do
    [ -f "$tmp/site/$f" ] && [ -s "$tmp/site/$f" ] || die "$f is missing or empty"
done
# Refuse a robots.txt that hides the whole site from every search engine.
awk '
    { sub(/\r$/, ""); sub(/#.*/, ""); key = $0; sub(/:.*/, "", key); gsub(/[ \t]/, "", key); key = tolower(key)
      value = $0; sub(/^[^:]*:/, "", value); gsub(/^[ \t]+|[ \t]+$/, "", value) }
    key == "user-agent" { if (!open) all = 0; if (value == "*" || value ~ /^\*[ \t]/) all = 1; open = 1; next }
    key == "allow" || key == "disallow" { open = 0; if (all && key == "disallow" && (value == "/" || value == "/*")) bad = 1 }
    END { exit bad }
' "$tmp/site/robots.txt" || die "robots.txt blocks the whole site (Disallow: / for *)"

chmod -R u=rwX,go=rX "$tmp/site"
name=$(date -u +%Y%m%d%H%M%S%N)
mkdir -p "$RELEASES"
mv "$tmp/site" "$RELEASES/$name"
switch "$name"

mapfile -t all < <(releases)
for ((i = 0; i < ${#all[@]} - KEEP; i++)); do
    [ "${all[i]}" = "$name" ] || rm -rf "$RELEASES/${all[i]:?}"
done
echo "Published $name"
