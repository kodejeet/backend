#!/usr/bin/env bash
# I own this cluster. A shell DATABASE_URL must never pick its target.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="${PGBIN:-$(pg_config --bindir)}:$PATH"
for tool in initdb pg_ctl createdb psql; do command -v "$tool" >/dev/null || { echo "Missing $tool. Set PGBIN." >&2; exit 1; }; done
unset PGHOSTADDR PGSERVICE PGOPTIONS
scratch=$(mktemp -d /tmp/count-lab.XXXXXXXX)
export PGHOST="$scratch" PGUSER=lab PGPORT=55262 PGDATABASE=counts
cleanup() {
  if [[ -f "$scratch/data/postmaster.pid" ]]; then
    pg_ctl -D "$scratch/data" -m fast -w stop || return 1
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
initdb --no-locale -E UTF8 -D "$scratch/data" -U lab --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$scratch/data" -l "$scratch/log" -o "-k $scratch -p $PGPORT -c listen_addresses=''" -w start ||
  { cat "$scratch/log" >&2; exit 1; }
[[ "$(psql -d postgres -XAtc 'SHOW data_directory')" == "$scratch/data" ]]
createdb --maintenance-db=postgres counts
psql -X -v ON_ERROR_STOP=1 -f schema.sql -f seed.sql -f queries.sql -f check.sql
psql -X -v ON_ERROR_STOP=1 -f schema.sql >/dev/null
echo 'Counts, reassignment, view refresh, rollback and reset passed.'
