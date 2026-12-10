#!/usr/bin/env bash
set -euo pipefail
project_root="$(cd "$(dirname "$0")/../.." && pwd)"
storage_root=/Volumes/ProjectsData/portfolio-private-staging
node_image="${STRAY_PREFLIGHT_IMAGE:-stray-map-release-preflight:3ec76d896}"
postgres_image=postgis/postgis:17-3.5
[[ -d "$storage_root" ]]
python3 /Volumes/ProjectsData/check_storage.py >/dev/null
/Users/hank/.local/bin/project-storage check --required-gib 1 >/dev/null
[[ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" == unix://* ]]
[[ "$(docker info --format '{{.OperatingSystem}}')" == *'Docker Desktop'* ]]
docker image inspect "$node_image" "$postgres_image" >/dev/null
fixture_root="$(mktemp -d "$storage_root/stray-facility-init-docker.XXXXXXXX")"
chmod 700 "$fixture_root"
name="$(basename "$fixture_root" | tr '[:upper:].' '[:lower:]-')"
pg_container="$name-pg"
node_container="$name-node"
owns_network=0
monitor_pid=''
cleanup() {
    if [[ -n "$monitor_pid" ]]; then kill "$monitor_pid" 2>/dev/null || true; wait "$monitor_pid" 2>/dev/null || true; fi
    for container in "$node_container" "$pg_container"; do
        owned="$(docker ps -aq --filter "name=^/${container}$" --filter "label=stray-init-fixture=$name" 2>/dev/null || true)"
        if [[ -n "$owned" ]]; then docker rm -f "$owned" >/dev/null 2>&1 || true; fi
    done
    if [[ "$owns_network" == 1 ]]; then docker network rm "$name" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
printf 'Synthetic evidence: %s\n' "$fixture_root"
# Preserve an extra 0.5 GiB buffer against other concurrent disk users.
(
    while :; do
        available="$(df -Pk / | awk 'NR==2 {print $4}')"
        if [[ "$available" =~ ^[0-9]+$ ]] && (( available < 21495808 )); then
            printf 'Stopped: internal disk crossed the 20.5 GiB test buffer.\n' >"$fixture_root/RESERVE_STOP.txt"
            owned="$(docker ps -q --filter "label=stray-init-fixture=$name" 2>/dev/null || true)"
            while IFS= read -r id; do
                if [[ -n "$id" ]]; then docker stop --timeout 2 "$id" >/dev/null 2>&1 || true; fi
            done <<< "$owned"
            exit 0
        fi
        sleep 2
    done
) &
monitor_pid=$!
docker network create --internal "$name" >/dev/null
owns_network=1
docker run --pull never --rm -d --platform linux/amd64 --name "$pg_container" --network "$name" \
    --label "stray-init-fixture=$name" \
    --network-alias fixture.railway.internal --tmpfs /var/lib/postgresql/data:rw,size=536870912 \
    -e PGDATA=/var/lib/postgresql/data/pgdata -e POSTGRES_DB=stray_king_init_fixture \
    -e POSTGRES_PASSWORD=fixture-local-only "$postgres_image" >/dev/null
ready=0
for attempt in {1..90}; do
    if docker exec "$pg_container" pg_isready -h 127.0.0.1 -d stray_king_init_fixture -U postgres >/dev/null 2>&1; then ready=1; break; fi
    [[ ! -e "$fixture_root/RESERVE_STOP.txt" ]]
    sleep 1
done
[[ "$ready" == 1 && ! -e "$fixture_root/RESERVE_STOP.txt" ]]
docker run --pull never --rm --platform linux/amd64 --name "$node_container" --network "$name" \
    --label "stray-init-fixture=$name" \
    -v "$project_root/tools:/repo/tools:ro" -w /repo \
    -e STRAY_INIT_SYNTHETIC=docker -e STRAY_INIT_DATA=/var/lib/postgresql/data/pgdata \
    -e DATABASE_URL=postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/stray_king_init_fixture \
    "$node_image" node tools/stray-map-pilot/king-facility-init-probe.cjs | tee "$fixture_root/RESULT.json"
[[ ! -e "$fixture_root/RESERVE_STOP.txt" ]]
for probe in king-facility king-refresh; do
    if [[ "$probe" == king-facility ]]; then
        fixture_db=stray_king_facility_fixture
        fixture_script=tools/stray-map-pilot/king-facility-map-probe.cjs
    else
        fixture_db=stray_king_refresh_fixture
        fixture_script=tools/stray-map-pilot/king-county-refresh-probe.cjs
    fi
    docker exec -u postgres "$pg_container" createdb -U postgres "$fixture_db"
    docker run --pull never --rm --platform linux/amd64 --name "$node_container" --network "$name" \
        --label "stray-init-fixture=$name" -v "$project_root/tools:/repo/tools:ro" -w /repo \
        -e DATABASE_URL="postgresql://postgres:fixture-local-only@fixture.railway.internal:5432/$fixture_db" \
        "$node_image" node "$fixture_script" | tee "$fixture_root/$probe.json"
    [[ ! -e "$fixture_root/RESERVE_STOP.txt" ]]
done
