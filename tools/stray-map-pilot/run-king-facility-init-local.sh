#!/usr/bin/env bash
set -euo pipefail
project_root="$(cd "$(dirname "$0")/../.." && pwd)"
storage_root=/Volumes/ProjectsData/portfolio-private-staging
require_root="$storage_root/20261126-stray-map-isolated-rebuild/workspace/apps/api/package.json"
[[ -d "$storage_root" && -f "$require_root" ]]
python3 /Volumes/ProjectsData/check_storage.py >/dev/null
/Users/hank/.local/bin/project-storage check --required-gib 1 >/dev/null
fixture_root="$(mktemp -d "$storage_root/stray-facility-init.XXXXXXXX")"
socket_dir="$(mktemp -d /tmp/stray-init.XXXXXXXX)"
chmod 700 "$fixture_root" "$socket_dir"
fixture_port=55439
cleanup() {
    if [[ -f "$fixture_root/pg/postmaster.pid" ]]; then pg_ctl -D "$fixture_root/pg" -m fast -w stop >>"$fixture_root/postgres.log" 2>&1 || true; fi
    rmdir "$socket_dir" 2>/dev/null || true
}
trap cleanup EXIT
printf 'Synthetic evidence: %s\n' "$fixture_root"
initdb -D "$fixture_root/pg" -U fixture_user --auth-local=trust --auth-host=reject --no-locale >"$fixture_root/initdb.log" 2>&1
pg_ctl -D "$fixture_root/pg" -l "$fixture_root/postgres.log" \
    -o "-c listen_addresses='' -c unix_socket_directories=$socket_dir -c port=$fixture_port -c max_connections=20" -w start >/dev/null
createdb -h "$socket_dir" -p "$fixture_port" -U fixture_user stray_king_init_fixture
cd "$project_root"
env -i PATH="/opt/homebrew/bin:/usr/bin:/bin" HOME="$socket_dir" LC_ALL=C \
    PGHOST="$socket_dir" PGPORT="$fixture_port" PGUSER=fixture_user PGDATABASE=stray_king_init_fixture \
    STRAY_INIT_SYNTHETIC=1 STRAY_INIT_DATA="$fixture_root/pg" \
    node tools/stray-map-pilot/king-facility-init-probe.cjs | tee "$fixture_root/RESULT.json"
