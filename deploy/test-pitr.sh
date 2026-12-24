#!/bin/sh
# Runs only inside a separate disposable container as postgres.
set -eu
test "${UBYSS_DRILL:-}" = disposable
export PATH="/usr/lib/postgresql/17/bin:$PATH"
export PGHOST=/tmp PGUSER=postgres
test ! -e /archive/wal
mkdir -p /archive/wal /archive/base
initdb -D /tmp/source -A trust >/dev/null
pg_ctl -D /tmp/source -o "-k /tmp -c listen_addresses='' -c archive_mode=on -c archive_library=basic_archive -c basic_archive.archive_directory=/archive/wal" -l /tmp/source.log start
psql -v ON_ERROR_STOP=1 -c 'create table proof(id int)'
sh /basebackup.sh once
psql -v ON_ERROR_STOP=1 -c 'insert into proof values(1)' -c "select pg_create_restore_point('before_second')" -c 'insert into proof values(2)' -c 'select pg_switch_wal()'
pg_ctl -D /tmp/source stop
cp -a /archive/base/verified-* /tmp/recovered
cat >>/tmp/recovered/postgresql.conf <<'EOF'
restore_command = 'cp /archive/wal/%f %p'
recovery_target_name = 'before_second'
recovery_target_action = 'promote'
EOF
touch /tmp/recovered/recovery.signal
pg_ctl -D /tmp/recovered -o "-k /tmp -c listen_addresses=''" -l /tmp/recovered.log start || { cat /tmp/recovered.log; exit 1; }
test "$(psql -Atc 'select array_agg(id) from proof')" = '{1}'
pg_ctl -D /tmp/recovered stop
echo "Recovered the first commit and excluded the second."
