# King facility proof initialization — isolated first stage

This commit is based on `cc02ddcf70916162e2770d03e7ffcb0ac189ac9a`. It only
prepares private proof storage for an existing King County refresh; it does not
mount the facility-map route, enable production settings, deploy, or change any
native App behavior. No new credential or access grant is created.

## Behavior

`photo-intake.install` accepts an optional boolean `kingFacilityProof`, default
`false`. A non-boolean value is rejected. With the default, the existing `ready`
and King refresh run without creating or inspecting `facility_refresh`. With
`true`, only the King worker's dedicated `kingReady` starts a separate, coalesced
migration after the original base initialization. The King refresh receives
`facilityProof:true` and waits for migration before performing source work.
Ordinary intake and read operations use only the original base initialization and
cannot trigger or retry this optional DDL. Thus a failed facility migration does
not change or delete existing cards, photographs or receipts, and cannot create
new facility proofs.

The migration uses `CREATE TABLE IF NOT EXISTS` inside a transaction with a
500 ms PostgreSQL lock timeout and a 2 s statement timeout. Before committing,
it checks the exact expected columns, types, nullability, primary key and check
constraints. A pre-existing incompatible table is refused rather than altered.
A concurrent cross-instance `CREATE` collision is retried once; other errors
leave proof initialization failed. The failed promise is cleared so the next
King worker attempt can retry; ordinary reads do not cause a retry storm.
PostgreSQL connection acquisition remains bounded
by the caller's pool configuration; the statement timeout does not bound time
waiting for a pool connection. The optional migration uses a connection from the
same pool, so very constrained pools can see short contention even though legacy
operations do not depend on migration success. The synthetic test includes eight
concurrent legacy reads with a two-connection pool while a DDL lock is held.

`kingFacilityProof:true` without `kingRefresh:true` does not initialize the
facility table. Both options must be configured for the worker to initialize it
and perform source refreshes. An existing table installed by the separate migration in
`cc02ddcf7` is accepted. This is not a public-read gate: any later map integration
must separately enforce feature closure and its own authorization, freshness and
visibility checks. It must also ensure no older proof-disabled King worker runs
concurrently. No claim of production rollout or live App verification is made.

## Reproduce the isolated regressions

```
bash tools/stray-map-pilot/run-king-facility-init-local.sh
bash tools/stray-map-pilot/run-king-facility-init-docker.sh
node --test tools/stray-map-pilot/*.test.cjs
```

Each database runner rechecks the external storage identity and 1 GiB peak plus
margin against the 20 GiB system reserve before starting. The local option uses a
new synthetic PostgreSQL cluster on ProjectsData, with no TCP listener and a
private Unix socket. It retains its synthetic data and result evidence on that
volume. The Docker option uses only already-installed Linux/amd64 images, creates
an internal-only network, uses a 512 MiB tmpfs for PostgreSQL data, and does not
build or pull images. It monitors available system space and stops its labelled
containers if the 20.5 GiB test buffer is crossed. Both use exact fixture identity,
mock source responses and self-made pixels; neither can connect to a production
database or fetch real source photos through its fixture transport. Runner output
identifies its private evidence directory. The test verifies the default, 30
concurrent `kingReady` calls, base `ready` doing no optional DDL without a King
worker, automatic startup initialization, 100 anonymous reads without DDL retry
after failure, two independent instances, successful proof creation,
real PostgreSQL lock timeout, failed proof refresh without source requests, legacy
read availability, retry after lock release, incompatible schema refusal and
repair, compatibility with the existing standalone migration, and absence of the
facility-map route. The test's schema drops affect only its newly created synthetic
database. The Docker runner also runs the existing King facility and King refresh
PostgreSQL probes in separate synthetic databases within that same bounded server.

Observed 2026-12-04: the complete isolated run passed with Node 22.23.3 and
PostgreSQL 17.5, including 100 anonymous card reads with zero optional DDL retries
after the synthetic lock failure, a successful later King worker retry, and both
existing PostgreSQL probes. The pilot unit suite passed 32/32. The three synthetic
JSON results are retained under
`/Volumes/ProjectsData/portfolio-private-staging/stray-facility-init-docker.Uy9w0hXy/`.
The runner removed only its own labelled containers and network after completion.
