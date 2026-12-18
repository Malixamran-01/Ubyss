#!/bin/sh
# Restores a Ubyss backup into the running stack. From the folder with compose.yaml:
#   sh deploy/restore.sh backups/ubyss-20261218-031500.dump
# It stops Ubyss, replaces the whole database with the dump, puts the backed-up master key back, and starts Ubyss.
set -eu
dump="${1:?Give the dump to restore, e.g. backups/ubyss-20261218-031500.dump}"
[ -f "$dump" ] || { echo "No such file: $dump"; exit 1; }
printf "This replaces everything in the Ubyss database with %s. Type restore to go on: " "$dump"
read -r answer
[ "$answer" = "restore" ] || { echo "Nothing changed."; exit 1; }

docker compose stop ubyss
docker compose exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error' < "$dump"
key="$(dirname "$dump")/master.key"
if [ -f "$key" ]; then
  docker compose run --rm --no-deps -v "$(cd "$(dirname "$key")" && pwd)/master.key:/restore.key:ro" --entrypoint sh ubyss -c 'cp /restore.key /data/master.key'
  echo "Put the master key back from $key."
fi
docker compose start ubyss
echo "Restored $dump. Ubyss is starting again."
