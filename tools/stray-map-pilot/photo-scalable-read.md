# External photo-card scalable read: isolated candidate

This is an additive, anonymous read for `/external-intake/v1/photo-cards`.
No query still returns at most 10 cards; the existing `cursor=photo_<32 lowercase hex>`
works unchanged. Response fields remain `success`, `cards`, and `nextCursor`.
This candidate is not a production deployment.

## Client contract

- `limit`: decimal integer 1–200 without leading zero; default 10. Ask for 200 to
  reduce the number of list requests. The last page can contain fewer cards.
- `cursor`: the previous `nextCursor`. Pass it with the same filters and limit.
  A valid but unknown cursor returns an empty page, as before. A withdrawn or
  expired existing cursor remains an ordering anchor and is never itself returned.
- Optional exact filters: `country` (two uppercase letters), `region` (uppercase
  country + hyphen + 1–3 alphanumeric characters), `kind` (`DOG`, `CAT`,
  `OTHER_STRAY`, `WILDLIFE`), `type` (`LOST`, `FOUND`, `SIGHTING`). Country and
  region must agree. No partial matches; missing region does not match a region
  filter. Unknown, repeated, malformed, oversized or unsupported parameters return
  HTTP 400 `INVALID_QUERY`; no query string is accepted on other routes.
- Only non-withdrawn rows whose `visible_until` exceeds the query time are read;
  the handler checks expiry again before serialization. Existing public projection
  controls all output and returns no private source keys or coordinates. SQL uses
  parameters and a 1.5-second database statement timeout, with failure surfaced
  as HTTP 503, not an invented empty page. No credential, identity, rate-limit,
  intake, visibility, or media policy changes.
- Source and arbitrary text search are intentionally unsupported: internal
  publisher IDs are not a published source taxonomy and unindexed free-text
  search would create a potentially expensive anonymous scan. A server-owned,
  indexed public taxonomy or bounded full-text design requires separate review.

Example: `GET /external-intake/v1/photo-cards?limit=200&country=US&region=US-WA&kind=DOG&type=FOUND`.
Continue until `nextCursor` is null. Honor 429/503 with backoff. Never silently
turn errors into a confirmed zero; discard stale results when a newer refresh wins.

## Consistency and capacity

Ordering is `submitted_at DESC, id DESC`. A page is a PostgreSQL statement
snapshot, not a multi-page snapshot: new rows ahead of an already-consumed cursor
appear on the next full refresh; withdrawal or expiry between pages can remove
rows, and refreshes can extend visibility. A client must replace/reconcile by
opaque `id` each full cycle, not sum counts across scans. A concurrent withdrawal
immediately after a read cannot retroactively remove the already delivered bytes;
media requests still independently enforce current visibility. No total count is
returned and a live scan cannot prove an exact point-in-time population.

`photo-scalable-read-index.sql` is an explicit proposed concurrent index, not an
automatic startup migration. Review its lock, disk and production load impact and
run it only in the authorized release window, outside a transaction. Its partial
ordering index makes ordinary ordered paging feasible, but filters may still scan
many nonmatching visible rows and are bounded by statement timeout. The synthetic
10,022-row correctness test is not a production load or latency guarantee.
A stable 10,000-card scan needs 50 list calls at limit 200 (51 when 10,001–10,200
are visible), plus retries and any separate media requests. The existing global
100/min/IP limiter remains in force. Multiple users, polling every 60 seconds,
and especially downloading thousands of images can still exceed that limit;
list pagination alone does not solve fan-out or provide a 10,000-image throughput
SLA. Clients should load visible-screen images lazily and treat 429 as partial or
unavailable, not success. Shared caching/delta feeds or independently bounded
thumbnail delivery need separate design and production validation.

## Map and thumbnails

This projection deliberately emits `mapMarkerEligible:false` and
`location.coordinates:null`. `photo.url` addresses the existing same-origin JPEG
media endpoint, which enforces withdrawal and expiry; it is a full stored image,
not a separately generated or size-bounded thumbnail. A client can scale it
visually in a card, but should not call that a bandwidth-optimized thumbnail.
No centroids, invented coordinates or current-custody inference are allowed.

The earlier captured native contract documents a device-based `/v1/animals`
read requiring numeric coordinates and an instant; an isolated external-origin
view was tested separately, not proven to be the current official App's anonymous
API. Original App source and an authorized test build were unavailable in that
record. Consequently neither a native anonymous map endpoint nor compatibility
with current App thumbnail rendering is established by this candidate. A positive
map feature needs a separately verified allowed native read contract (no fabricated
device), location provenance and semantics, explicit sensitivity/privacy checks,
revocation/expiry enforcement and a verified real or isolated App build. A small,
sanitary derived thumbnail endpoint would need its own bounded codec/storage,
cache invalidation and load tests. Until then, only region cards can show these
external photographs; do not turn them into map markers.

## Reproduce

With the existing Docker Desktop images `stray-map-release-preflight:3ec76d896`
and `postgis/postgis:17-3.5`, run:

```
node --test tools/stray-map-pilot/*.test.cjs
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh scalable-read
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh publish
```

The runner creates its own internal-only fixture network and disposable database;
it requires the exact synthetic DSN, Linux/amd64 and no production credentials.
It seeds 10,022 synthetic records, checks old and new pagination, filters,
repeated and injection-like parameters, withdrawals, expiry, private-key and
coordinate omission. The existing `publish` regression covers legacy API behavior.
