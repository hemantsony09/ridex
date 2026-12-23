#!/usr/bin/env bash
# Nightly backup: the database (pg_dump -Fc from the db container) and the CMS pictures.
# website/deploy/setup.sh installs it as /usr/local/sbin/goridex-backup with a systemd timer.
# Restore the database with pg_restore; the archive unpacks into /opt/ridex/storage.
# ponytail: the backups stay on the same disk; copy them off the server to survive losing it.
set -euo pipefail
umask 077

APP=${RIDEX_APP:-/opt/ridex} # the overrides are for tests
DEST=${RIDEX_BACKUPS:-/var/backups/goridex}
KEEP=14
stamp=$(date -u +%Y%m%d%H%M%S)

mkdir -p "$DEST"
chmod 700 "$DEST"
rm -f "$DEST"/*.part

# A file gets its final name only when complete, so a failed run never pushes out a good backup.
docker compose --project-directory "$APP" exec -T db \
    sh -c 'exec pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' >"$DEST/db-$stamp.dump.part"
[ -s "$DEST/db-$stamp.dump.part" ] || { echo "backup: the database dump is empty" >&2; exit 1; }
mv "$DEST/db-$stamp.dump.part" "$DEST/db-$stamp.dump"

if [ -d "$APP/storage/cms" ]; then
    tar -czf "$DEST/cms-$stamp.tar.gz.part" -C "$APP/storage" cms
    mv "$DEST/cms-$stamp.tar.gz.part" "$DEST/cms-$stamp.tar.gz"
else
    echo "backup: no $APP/storage/cms yet (no pictures uploaded)"
fi

for pattern in 'db-*.dump' 'cms-*.tar.gz'; do
    find "$DEST" -maxdepth 1 -name "$pattern" | sort | head -n "-$KEEP" | xargs -r rm -f --
done
