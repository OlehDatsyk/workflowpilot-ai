#!/bin/sh
# Starts the temporary database of the demo, then the app. See demo.Dockerfile.
set -e
bin=$(ls -d /usr/lib/postgresql/*/bin | tail -n 1)
rm -rf /demo/data
# Only a socket inside the container is opened, never a network port, so no password is needed.
"$bin/initdb" -D /demo/data -U node -A trust -E UTF8 --locale=C.UTF-8 --no-sync >/dev/null
cat >> /demo/data/postgresql.conf <<'CONF'
listen_addresses = ''
unix_socket_directories = '/demo'
unix_socket_permissions = 0700
max_connections = 30
shared_buffers = 32MB
dynamic_shared_memory_type = mmap
# The data is temporary, so there is nothing to protect against a crash.
fsync = off
synchronous_commit = off
full_page_writes = off
CONF
"$bin/pg_ctl" -D /demo/data -w -l /demo/postgres.log start >/dev/null || { cat /demo/postgres.log; exit 1; }
node dist/migrate-cli.js
exec node scripts/start-all.mjs
