# King County public facility projection — isolated candidate

This optional projection is not installed or deployed. It reads only previously
published external King County photo receipts; it neither reads native App tables
nor creates devices, changes receipts, imports cases or obtains credentials.
Existing external coarse cards remain `mapMarkerEligible:false`.

## Evidence and meaning

[King County's own RASKC page](https://kingcounty.gov/en/dept/executive-services/animals-pets-pests/regional-animal-services)
identifies the public King County Pet Adoption Center at 21615 64th Ave S, Kent,
WA 98032. On 2026-12-04, the official `azpa-gwmk` API returned 51 FOUND records
with that exact complete `current_location` string; this is a point-in-time source
count, not a claim that all 51 have local receipts or currently remain there.
The [Census geocoder result for that address](https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=21615+64TH+AVE+S+KENT%2C+WA+98032&benchmark=Public_AR_Current&format=json)
returned one address match at longitude -122.25477342503, latitude 47.408351610484.
The projection rounds to longitude -122.2548, latitude 47.4084. It is a
TIGER street-address match and approximate public facility location: **not** a
found place, last-seen location, exact animal position, or evidence of a rescue.
The endpoint supplies the facility name, public address, bilingual wording, and
both official evidence URLs so clients can display that distinction prominently.

## Private verification and lifecycle

`king-facility-map-migration.sql` only adds a separate generation-gate table;
existing rows and receipt IDs are preserved. It is an explicit opt-in migration,
not startup DDL. `facilityProof` defaults false in the existing King worker and
the new route's `enabled` defaults false; both must remain closed until a reviewed
integration and migration window. There is no automatic production installation.

When explicitly enabled in a controlled integration, the existing worker first
starts a new `CHECKING` generation, invalidating every earlier facility proof.
It requests a complete, unfiltered official snapshot, bounded to under 2,000 rows
and 5 MiB, and requires the official row count before and after that request to
match the returned length. This reduces truncation risk but is not a transactional
snapshot guarantee: upstream records can still change without changing the count.
Truncation, invalid source, interruption and snapshot outage leave the
generation unavailable. It selects at most 100 existing eligible King receipts;
for each, it validates its stable source identity, FOUND, cat/dog, Received on,
exact facility name **and** address, matching care date, case URL, and original
photo SHA against the source photo bytes. Duplicate source identities, including
a conflicting home/unknown row, do not establish proof. Only successful checks
write a private `facilityMap` evidence object carrying the generation, checked
at, exact-match assertion, custody date, source-case URLs and original photo hash.
The batch becomes `COMPLETE` only after the scan. A changed address, missing row,
photo mismatch, ambiguous record or individual photo outage yields no proof for
that case. The API requires the current completed generation, valid proof for
that generation, matching original evidence and payload, non-withdrawal and both
the existing card's expiry and a 15-minute proof window. It never returns the
private source key, raw source row, private photo evidence or an address supplied
by the source record.

The earliest detectable change is **at the next refresh**. As soon as that check
starts, the prior map and facility-media view is unavailable; polling cannot make
an upstream change immediately observable between checks. A crash leaves the gate
closed. An old, proof-disabled worker running concurrently cannot invalidate the
facility gate on its own: integration must ensure every King refresher uses the
same gated protocol and that an older instance cannot continue polling. Overlap,
source limits, the 100-case cap, the source snapshot size and production load
need explicit deployment rehearsal; this implementation does not claim 10,000
simultaneous cases. Where the existing card endpoint has a separate lifecycle,
this candidate's photo endpoint becomes inaccessible as soon as its facility
proof fails; it does not claim to revoke already delivered bytes or change the
independent legacy `/photo-media/:id` endpoint.

## Proposed anonymous API

`GET /external-intake/v1/facility-map?west=-123&south=47&east=-122&north=48&limit=50`.
All four finite decimal bounds are required, west < east and south < north, with
at most four degrees per axis; antimeridian boxes are unsupported. `limit` is
1–100 (default 50); `cursor` is the previous `nextCursor`. Unknown, repeated or
invalid fields return 400. A box not containing the fixed facility returns
`coverage:OUTSIDE_FACILITY`; a current completed generation returns
`coverage:CHECKED_SUBSET`, a single facility object and a bounded `reports` array
of opaque existing receipt IDs, dog/cat kind, verification time, card expiry,
`facilityValidUntil` and a facility-scoped photo path. This is not an exhaustive count of all source
animals. A missing, checking, failed or expired generation returns 503; clients
must not turn it into a confirmed zero. Pagination uses existing receipt order,
not a multi-page snapshot; restart and reconcile by ID after a generation change.
Clients must remove the corresponding map marker and image by `facilityValidUntil`,
clear them on 503 or a failed refresh, and refresh on the existing polling cadence;
`no-store` alone cannot clear an image already displayed in client memory.

`GET /external-intake/v1/facility-map/photo/:receiptId` reads the existing
sanitized JPEG bytes and verifies their stored hash and current facility evidence
again before returning them. An ineligible, withdrawn or expired case returns 404;
errors return 503. Both endpoints use `no-store`, bounded queries, a 1.5-second
statement timeout and a 30/minute per-IP route setting when installed with the
existing Fastify rate-limit plugin. Actual proxy identity, cross-instance limits,
CORS, load and race behavior still need integration testing. Disabling the route
returns 404 and does not delete receipts. Existing 5-minute worker scheduling is
not changed by this candidate. Returned photo paths are relative to the API
origin, not necessarily to the eclawbot Web origin.

## Reproduce

```
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh king-facility
bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh king-refresh
node --test tools/stray-map-pilot/*.test.cjs
```

The Docker runner requires its pre-existing Linux/amd64 Node image and PostGIS
image, uses an internal-only Docker network and the exact synthetic fixture DSN,
and injects a self-generated JPEG and mock source responses. No production
database, real animal, external photo, credentials or deployment is used.

Observed on 2026-12-04: the PostGIS fixture passed its two independent receipt
checks, exact facility and photo checks, generation fencing, home/ambiguous/
missing/duplicate exclusion, source-count mismatch, source/photo outages, expiry,
withdrawal, bbox/pagination, corrupted photo hash, incompatible-source exclusion,
and legacy-card separation. The existing King refresh PostGIS probe also passed;
the pilot unit suite passed 32/32. Earlier fixture attempts encountered a local
connection timeout and an incorrectly typed timestamp query; neither is counted
as a pass, and both were followed by the successful final run. No CI or live App
acceptance was performed for this candidate.
