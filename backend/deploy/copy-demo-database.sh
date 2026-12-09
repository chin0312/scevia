#!/bin/bash
# Copies the local demo database (shared market, lifecycle, FX and review evidence plus the Sample portfolio) into
# the Railway PostgreSQL service for the public read-only demo, then keeps only the Sample portfolio there.
# Opens a temporary public TCP proxy on the Postgres service and deletes it when done. Never prints credentials.
#
# Usage (from the repository root, Railway CLI linked to the scevia project):
#   SOURCE_ENV=/path/to/backend/.env SAMPLE_PORTFOLIO_ID=<uuid> sh backend/deploy/copy-demo-database.sh
set -euo pipefail
: "${SOURCE_ENV:?Path to the .env holding the local DATABASE_URL}"
: "${SAMPLE_PORTFOLIO_ID:?The Sample portfolio to keep}"
SOURCE_DB_NAME="${SOURCE_DB_NAME:-scevia_demo}"
SOURCE_URL="$(grep '^DATABASE_URL=' "$SOURCE_ENV" | cut -d= -f2- | tr -d '"' | sed -E "s#/[^/?]+(\?.*)?\$#/$SOURCE_DB_NAME#")"
DUMP="$(mktemp -t scevia-demo).dump"
trap 'rm -f "$DUMP"' EXIT

echo "1/5 Dumping the local demo database"
pg_dump "$SOURCE_URL" -Fc --no-owner --no-privileges -n public -n drizzle -f "$DUMP"

echo "2/5 Opening a temporary TCP proxy on Railway Postgres"
PROXY_ID="$(railway tcp-proxy create -s Postgres --port 5432 --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')"
cleanup() { echo "5/5 Removing the TCP proxy"; railway tcp-proxy delete -s Postgres "$PROXY_ID" --yes >/dev/null 2>&1 || echo "Remove TCP proxy $PROXY_ID in the Railway dashboard"; rm -f "$DUMP"; }
trap cleanup EXIT
for _ in $(seq 1 30); do
  TARGET_URL="$(railway variables -s Postgres --json | python3 -c 'import json,sys; print(json.load(sys.stdin).get("DATABASE_PUBLIC_URL",""))')"
  [ -n "$TARGET_URL" ] && pg_isready -d "$TARGET_URL" -t 5 >/dev/null 2>&1 && break
  sleep 5
done
[ -n "$TARGET_URL" ] || { echo "The proxy's public URL did not appear"; exit 1; }

echo "3/5 Restoring into Railway (replaces the app's tables)"
pg_restore -d "$TARGET_URL" --clean --if-exists --no-owner --no-privileges --single-transaction "$DUMP"

echo "4/5 Keeping only the Sample portfolio"
psql "$TARGET_URL" -v ON_ERROR_STOP=1 -q -v keep="$SAMPLE_PORTFOLIO_ID" <<'SQL'
DELETE FROM portfolios WHERE id <> :'keep';
SELECT count(*) AS portfolios_left FROM portfolios;
SQL
