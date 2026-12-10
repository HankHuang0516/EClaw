# Facility-map stage 2 — isolated candidate and rerun plan

Base: `92b16abc4090382ef9e095211922112659fb10e2`. The candidate is implemented
in this independent worktree only; it has not been deployed or validated against
PostgreSQL. Existing intake and read/write OIDC code remain unchanged.

`photo-intake.install` accepts strictly boolean `facilityMap`, default `false`.
`true` requires both `kingRefresh === true` and `kingFacilityProof === true`.
Invalid settings fail before workers start; disabled mode does not load or mount
the facility module. Enabled mode mounts its existing handlers on the parent app,
not in the intake parser's scope, so the existing 413/415 parser-error handler
does not reinterpret facility-map errors. The same pool, dynamic `enabled` callback
and clock are passed through. Turning off the configuration leaves the route
unregistered; a false runtime callback returns 404.

The placement is a static design conclusion, **not a measured HTTP result**. In
particular, 429 rate-limiting, 400/404/503 map errors and legacy 413/415 must be
verified with the real Fastify rate-limit plugin and parent server error handler.
The existing standalone map probe is insufficient to prove the actual
`photo-intake.install` mount. The new synthetic `king-facility-mount-probe.cjs`
uses that real entry, injects only mocked source transport, and exercises valid
photo, exact source checks, outage, withdrawal, rollback, read/write role boundary
and HTTP status semantics. Its synthetic role callbacks do not themselves prove
GitHub OIDC: run the existing identity unit tests and, when budget permits, the
existing photo-publish OIDC regression separately.

A source change becomes observable at the next refresh, not immediately upstream.
The new facility-photo path has its own evidence/withdrawal gate; the older
`/photo-media/:id` path retains its separate existing lifecycle. A server response
already delivered to a client cannot be recalled. None of these candidate changes
alters deployment, production data, credentials or the existing patrol.

## Reproduce after storage recovers

1. Check `/Volumes/ProjectsData` identity and this worktree's version. Before
   every task, use the job-specific peak plus margin and maintain 20 GiB free.
   For the Docker PostgreSQL fixture, require at least
   `/Users/hank/.local/bin/project-storage check --required-gib 1`; stop if it
   fails. Do not build or pull images.
2. For the small in-memory scope probe, separately check a 0.1 GiB budget, then run
   `node --test tools/stray-map-pilot/king-facility-scope-probe.cjs`. It requires
   existing Fastify and rate-limit dependencies from the checked local API
   workspace or the existing `/app` test image. It deliberately uses no database.
3. With the 1 GiB fixture guard passing and the pre-existing Node/PostGIS images,
   run `bash tools/stray-map-rebuild/run-scheduled-photo-probe.sh facility-mount`.
   The runner creates an internal-only Docker network and a disposable database
   with an exact synthetic DSN; it uses self-made pixels and mocked source reads.
4. Run `node --test tools/stray-map-pilot/*.test.cjs` under its own space guard,
   and the existing `king-facility`, `king-refresh` and `publish` PostgreSQL probes
   as appropriate under individual 1 GiB guards. Retain their results and report
   actual passes/failures; never describe an unrun check as passed.

During candidate preparation, the scope/mount tests and PostgreSQL regression were
**not run**: the 0.1 GiB guard found only 19.41 GiB free. Before that drop,
`node --check` passed for `photo-intake.cjs` and `king-facility-mount-probe.cjs`,
and `bash -n` passed for the fixture runner. The checked `photo-intake.cjs` was
subsequently changed to pre-load the optional module before side effects; that
final edit was not syntax checked. The scope probe was added after the failed
guard and has not been executed. Final candidate changes still require the checks
above and review by the main release owner. No deployment occurred.
