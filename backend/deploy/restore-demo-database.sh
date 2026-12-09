#!/usr/bin/env bash
# Connect through an authenticated private tunnel. Use PGHOST for the cert name and
# PGHOSTADDR for the tunnel address. Configure PGPASSFILE privately when needed.
set -euo pipefail
umask 077
: "${PGHOST:?Expected certificate DNS name}"
: "${PGHOSTADDR:?Private or forwarded address}"
: "${PGDATABASE:?Explicit target database}"
: "${PGUSER:?Explicit target role}"
: "${PGSSLROOTCERT:?Path to the verified PostgreSQL root CA}"
: "${EXPECTED_DB_SYSTEM_ID:?System identifier obtained independently from the intended Railway service}"
: "${EXPECTED_CA_SHA256:?SHA-256 fingerprint from the intended database deployment}"
: "${SANITIZED_DUMP:?Prepared Sample-only archive}"
: "${BACKUP_DIR:?Private backup directory}"
: "${PUBLIC_DEMO_PRINCIPAL_ID:?Exact owner configured on the Railway application}"
export PGSSLMODE=verify-full
unset PGSERVICE PGOPTIONS
actual_ca="$(openssl x509 -in "$PGSSLROOTCERT" -noout -fingerprint -sha256)"
[[ "${actual_ca#*=}" == "$EXPECTED_CA_SHA256" ]]
[[ "$(psql -X -Atq -c 'select system_identifier from pg_control_system()')" == "$EXPECTED_DB_SYSTEM_ID" ]]
[[ "$(psql -X -Atq -c 'select ssl from pg_stat_ssl where pid=pg_backend_pid()')" == t ]]
sql="$(mktemp)"
trap 'rm -f "$sql"' EXIT
pg_restore --data-only --schema=scevia --no-owner --no-privileges --file="$sql" "$SANITIZED_DUMP"
backup="$(mktemp "$BACKUP_DIR/scevia-before-import.XXXXXX")"
pg_dump -Fc --no-owner --no-privileges --file="$backup"
# Lock the owner/portfolio tables for the duration of the import. Refuse a replacement
# of existing workspaces, including a partially imported Sample.
{
  cat <<'SQL'
LOCK TABLE scevia.users, scevia.portfolios IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT FROM scevia.users) OR EXISTS (SELECT FROM scevia.portfolios) THEN
    RAISE EXCEPTION 'Target already contains owner data';
  END IF;
END $$;
SQL
  cat "$sql"
  cat <<'SQL'
SELECT 1 / ((count(*) = 1 AND count(*) FILTER (WHERE id = :'expected_owner'::uuid) = 1)::int)
FROM scevia.users;
SQL
} | psql -X -q --set expected_owner="$PUBLIC_DEMO_PRINCIPAL_ID" --single-transaction --set ON_ERROR_STOP=1 --file=-
printf 'Sanitized data restored. Private pre-import backup: %s\n' "$backup"
