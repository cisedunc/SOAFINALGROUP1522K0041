#!/usr/bin/env bash
# Create + seed the five databases on a local Postgres (for running without Docker).
# Usage: PGHOST=localhost PGUSER=postgres PGPASSWORD=postgres npm run db:init:local
set -euo pipefail
cd "$(dirname "$0")/../db/init"
for db in account_db menu_db order_db kitchen_db inventory_db; do
  psql -v ON_ERROR_STOP=1 -d postgres -qc "DROP DATABASE IF EXISTS $db" ;
done
for f in *.sql; do
  echo "-> $f"
  psql -v ON_ERROR_STOP=1 -d postgres -q -f "$f"
done
echo "Done."
