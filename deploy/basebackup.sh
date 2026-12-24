#!/bin/sh
set -eu
umask 077
while :; do
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  dest="/archive/base/pending-$stamp"
  pg_basebackup --pgdata="$dest" --wal-method=stream --checkpoint=fast --no-password
  pg_verifybackup "$dest"
  mv "$dest" "/archive/base/verified-$stamp"
  [ "${1:-}" = once ] && exit 0
  sleep 86400
done
