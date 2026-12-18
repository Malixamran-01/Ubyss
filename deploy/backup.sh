#!/bin/sh
# Ubyss backups: a compressed dump of the database and a copy of the master key, once a day,
# kept for UBYSS_BACKUP_KEEP_DAYS days in /backups (./backups on the host). Runs in the "backup" service.
# Copy ./backups somewhere off this server too: a backup on the same disk does not survive the disk.
set -eu
KEEP_DAYS="${UBYSS_BACKUP_KEEP_DAYS:-14}"
AT="${UBYSS_BACKUP_AT:-03:15}"
mkdir -p /backups

backup() {
  stamp="$(date -u +%Y%m%d-%H%M%S)"
  tmp="/backups/.ubyss-$stamp.dump.part"
  echo "backup: dumping the database"
  pg_dump --format=custom --compress=6 --no-owner --file="$tmp" && mv "$tmp" "/backups/ubyss-$stamp.dump"
  # Without the master key, saved connection secrets in the dump cannot be read.
  if [ -f /data/master.key ]; then cp /data/master.key "/backups/master.key" && chmod 600 /backups/master.key; fi
  find /backups -name 'ubyss-*.dump' -mtime "+$KEEP_DAYS" -delete
  echo "backup: kept /backups/ubyss-$stamp.dump ($(du -h "/backups/ubyss-$stamp.dump" | cut -f1)); older than $KEEP_DAYS days removed"
}

if [ "${1:-}" = "now" ]; then backup; exit 0; fi

# One at start (so a new install has one at once), then daily at $AT UTC.
backup || echo "backup: failed, will try again at $AT UTC"
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "$(date -u +%F) $AT" +%s 2>/dev/null || echo $((now + 86400)))
  [ "$next" -le "$now" ] && next=$((next + 86400))
  sleep $((next - now))
  backup || echo "backup: failed, will try again tomorrow"
done
