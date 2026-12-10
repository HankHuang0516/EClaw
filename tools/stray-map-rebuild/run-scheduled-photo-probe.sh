#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "$0")/../.." && pwd)"
node_image="${STRAY_PREFLIGHT_IMAGE:-stray-map-release-preflight:3ec76d896}"
postgres_image=postgis/postgis:17-3.5
case "${1:-scheduled}" in
    scheduled) fixture_db=stray_photo_schedule_fixture; probe=tools/stray-map-rebuild/scheduled-photo-probe.cjs ;;
    publish) fixture_db=stray_photo_publish_fixture; probe=tools/stray-map-pilot/photo-publish-probe.cjs ;;
    flickr) fixture_db=stray_flickr_sync_fixture; probe=tools/stray-map-pilot/photo-flickr-sync-probe.cjs ;;
    moa-refresh) fixture_db=stray_moa_refresh_fixture; probe=tools/stray-map-pilot/moa-refresh-probe.cjs ;;
    vienna-refresh) fixture_db=stray_vienna_refresh_fixture; probe=tools/stray-map-pilot/vienna-refresh-probe.cjs ;;
    montgomery-refresh) fixture_db=stray_montgomery_refresh_fixture; probe=tools/stray-map-pilot/montgomery-refresh-probe.cjs ;;
    king-refresh) fixture_db=stray_king_refresh_fixture; probe=tools/stray-map-pilot/king-county-refresh-probe.cjs ;;
    nokill-refresh) fixture_db=stray_nokill_refresh_fixture; probe=tools/stray-map-pilot/nokill-refresh-probe.cjs ;;
    museaux-refresh) fixture_db=stray_museaux_refresh_fixture; probe=tools/stray-map-pilot/museaux-refresh-probe.cjs ;;
    museaux-batch) fixture_db=stray_museaux_batch_fixture; probe=tools/stray-map-pilot/museaux-batch-refresh-probe.cjs ;;
    museaux-scale) fixture_db=stray_museaux_scale_fixture; probe=tools/stray-map-pilot/museaux-batch-scaling-probe.cjs ;;
    scalable-read) fixture_db=stray_photo_read_fixture; probe=tools/stray-map-pilot/photo-scalable-read-probe.cjs ;;
    king-facility) fixture_db=stray_king_facility_fixture; probe=tools/stray-map-pilot/king-facility-map-probe.cjs ;;
    facility-mount) fixture_db=stray_facility_mount_fixture; probe=tools/stray-map-pilot/king-facility-mount-probe.cjs ;;
    *) echo 'Expected scheduled, publish, flickr, moa-refresh, vienna-refresh, montgomery-refresh, king-refresh, nokill-refresh, museaux-refresh, museaux-batch, museaux-scale, scalable-read, king-facility or facility-mount' >&2; exit 2 ;;
esac
fixture_host=fixture.railway.internal
fixture_password=fixture-local-only

docker_uri="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
[[ "$docker_uri" == unix://* && "$(docker info --format '{{.OperatingSystem}}')" == *"Docker Desktop"* ]]
docker image inspect "$node_image" "$postgres_image" >/dev/null
fixture_lease="$(mktemp -d /tmp/stray-scheduled-photo.XXXXXX)"
private_network="$(basename "$fixture_lease" | tr '[:upper:].' '[:lower:]-')"
fixture_container="$private_network-pg"
owns_network=0
owns_container=0
cleanup() {
    if [[ "$owns_container" == 1 ]]; then docker rm -f "$fixture_container" >/dev/null 2>&1 || true; fi
    if [[ "$owns_network" == 1 ]]; then docker network rm "$private_network" >/dev/null 2>&1 || true; fi
    rmdir "$fixture_lease"
}
trap cleanup EXIT
docker network create --internal "$private_network" >/dev/null
owns_network=1
docker run --pull never --rm -d --platform linux/amd64 --name "$fixture_container" --network "$private_network" \
    --network-alias "$fixture_host" -e POSTGRES_DB="$fixture_db" -e POSTGRES_PASSWORD="$fixture_password" "$postgres_image" >/dev/null
owns_container=1
for attempt in {1..36}; do
    if docker exec "$fixture_container" pg_isready -h 127.0.0.1 -d "$fixture_db" -U postgres >/dev/null 2>&1; then break; fi
    sleep 1
done
docker run --pull never --rm --platform linux/amd64 --network "$private_network" -v "$project_root/tools:/repo/tools:ro" -w /repo \
    -e DATABASE_URL="postgresql://postgres:$fixture_password@$fixture_host:5432/$fixture_db" \
    "$node_image" node "$probe"
