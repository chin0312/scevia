#!/usr/bin/env bash
# Prepare locally: STAGING_DATABASE_URL=... SAMPLE_CAPTURE=/absolute/capture.json \
#   APPROVED_EVIDENCE_SQL=/absolute/shared-evidence.sql PUBLIC_DEMO_PRINCIPAL_ID=... \
#   EXPECTED_MARKETS=46 EXPECTED_TRADES=97 EXPECTED_OPEN_HOLDINGS=32 \
#   OUTPUT_DIR=/private/empty-directory bash backend/deploy/copy-demo-database.sh
# Restore is a separate operator action over authenticated private transport.
set -euo pipefail
umask 077
: "${STAGING_DATABASE_URL:?A new disposable local PostgreSQL database is required}"
: "${SAMPLE_CAPTURE:?Absolute path to the approved capture}"
: "${APPROVED_EVIDENCE_SQL:?Reviewed Sample-only shared evidence SQL}"
: "${PUBLIC_DEMO_PRINCIPAL_ID:?The UUID configured on the Railway application}"
: "${OUTPUT_DIR:?Existing private directory for the sanitized export}"
# The approved capture's own counts (the revised Sample: 46 markets, 97 executions, 32 open holdings).
: "${EXPECTED_MARKETS:?Approved market count}" "${EXPECTED_TRADES:?Approved execution count}" "${EXPECTED_OPEN_HOLDINGS:?Approved open-holding count}"
[[ "$EXPECTED_MARKETS$EXPECTED_TRADES$EXPECTED_OPEN_HOLDINGS" =~ ^[0-9]+$ ]]
[[ "$PUBLIC_DEMO_PRINCIPAL_ID" =~ ^[0-9a-fA-F-]{36}$ ]]
python3 - "$SAMPLE_CAPTURE" "$OUTPUT_DIR" <<'PY'
import json, os, pathlib, re, sys
from urllib.parse import urlsplit
url = urlsplit(os.environ['STAGING_DATABASE_URL'])
assert url.hostname in ('localhost', '127.0.0.1', '::1') and not url.query
assert re.fullmatch(r'/scevia_stage_[a-z0-9_]+', url.path)
capture, out = map(pathlib.Path, sys.argv[1:])
assert capture.is_absolute() and out.is_absolute()
assert not out.is_symlink() and out.stat().st_uid == os.getuid()
assert out.stat().st_mode & 0o077 == 0 and not any(out.iterdir())
data = json.loads(capture.read_text())
assert data['evidenceKind'] == 'authorized_capture'
assert (len(data['markets']), len(data['trades'])) == (int(os.environ['EXPECTED_MARKETS']), int(os.environ['EXPECTED_TRADES']))
PY
unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGOPTIONS
export DATABASE_URL="$STAGING_DATABASE_URL" DB_SSL=false
unset DB_SSL_CA_PEM
[[ "$(psql -X -Atq "$DATABASE_URL" -c "SELECT count(*) FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('information_schema','public')")" == 0 ]]
[[ "$(psql -X -Atq "$DATABASE_URL" -c "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace")" == 0 ]]
temp="$(mktemp -d)"
pid=''
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf "$temp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$(dirname "$0")/../.."
npm run db:migrate --prefix backend
psql -X -q "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$APPROVED_EVIDENCE_SQL" >"$temp/import.log" 2>&1 || {
  echo 'Approved evidence import failed in local staging.' >&2
  exit 1
}
export DEV_AUTH_TOKEN="$(openssl rand -hex 32)"
export DEV_PRINCIPAL_ID="$PUBLIC_DEMO_PRINCIPAL_ID"
port="${STAGING_APP_PORT:-39871}"
[[ "$port" =~ ^[0-9]{4,5}$ ]]
# Refuse to send the staging credential to a pre-existing listener.
if curl --silent --max-time 1 "http://127.0.0.1:$port/healthz" >/dev/null; then exit 1; fi
env -i PATH="$PATH" DATABASE_URL="$DATABASE_URL" DB_SSL=false DEV_AUTH_TOKEN="$DEV_AUTH_TOKEN" DEV_PRINCIPAL_ID="$DEV_PRINCIPAL_ID" NODE_ENV=development DEPLOYMENT_PROFILE=local AUTH_MODE=development HOST=127.0.0.1 PORT="$port" \
  DEMO_CAPTURE_AUTHORIZED=YES DEMO_DATASET_PATH="$SAMPLE_CAPTURE" \
  node backend/dist/server.js >"$temp/server.log" 2>&1 &
pid=$!
base="http://127.0.0.1:$port"
for _ in {1..30}; do
  kill -0 "$pid"
  if curl --silent --fail "$base/readyz" >/dev/null; then break; fi
  sleep 1
done
api() { curl --silent --show-error --fail -H "Authorization: Bearer $DEV_AUTH_TOKEN" "$@"; }
api -H 'Content-Type: application/json' -d '{}' "$base/v1/sample" >"$temp/sample.json"
portfolio="$(jq -er --argjson m "$EXPECTED_MARKETS" --argjson t "$EXPECTED_TRADES" 'select(.status=="available" and .mode=="demo" and (.markets|length)==$m and (.trades|length)==$t) | .portfolioId' "$temp/sample.json")"
api "$base/v1/portfolios/$portfolio/tracking/valuation?currency=USD" >"$temp/valuation.json"
jq -e --argjson h "$EXPECTED_OPEN_HOLDINGS" '[.holdings[] | select((.quantity|tonumber)>0)] | length == $h' "$temp/valuation.json" >/dev/null
api -H 'Content-Type: application/json' -d '{}' "$base/v1/simulations" >"$temp/simulations.json"
psql -X -Atq "$DATABASE_URL" -v ON_ERROR_STOP=1 -v owner="$PUBLIC_DEMO_PRINCIPAL_ID" -v portfolio="$portfolio" <<'SQL' | grep -qx t
SELECT (SELECT count(*) FROM scevia.users) = 1
   AND (SELECT count(*) FROM scevia.users WHERE id = :'owner') = 1
   AND (SELECT count(*) FROM scevia.portfolios) = 2
   AND (SELECT count(*) FROM scevia.portfolios WHERE owner_id = :'owner') = 2
   AND (SELECT count(*) FROM scevia.portfolios WHERE id = :'portfolio' AND demo IS NOT NULL) = 1
   AND (SELECT count(*) FROM scevia.portfolios WHERE simulation_only) = 1
   AND EXISTS (SELECT FROM scevia.provider_accounts)
   AND NOT EXISTS (SELECT FROM scevia.provider_accounts WHERE portfolio_id <> :'portfolio'
     OR kind <> 'file_import' OR external_account_id NOT LIKE 'simulation:%')
   AND EXISTS (SELECT FROM scevia.reviewed_event_classifications)
   AND EXISTS (SELECT FROM scevia.reviewed_binary_rules)
   AND EXISTS (SELECT FROM scevia.shared_market_observations)
   AND EXISTS (SELECT FROM scevia.fx_references)
   AND EXISTS (SELECT FROM scevia.reviewed_settlement_constraints);
SQL
pg_dump "$DATABASE_URL" --data-only --schema=scevia -Fc --no-owner --no-privileges --file="$temp/sample.dump"
mv "$temp/sample.dump" "$OUTPUT_DIR/sample.dump"
printf 'Sanitized export prepared: %s markets, %s hypothetical executions, %s open holdings. No upload performed.\n' "$EXPECTED_MARKETS" "$EXPECTED_TRADES" "$EXPECTED_OPEN_HOLDINGS"
