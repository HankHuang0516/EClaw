# Facility-map GitHub-hosted synthetic CI candidate

This is an isolated CI candidate based on `08b176f35876eec1aa4b08c8f2a62d9d1efa8810`.
It is **not yet a runnable verified test**: no complete, reviewed transitive
`package-lock.json` is committed in this change. No dependency package, Mac runtime
capture, original Stray Map source, credential or production database is copied
into the repository. The four direct test dependencies match the supplied
production versions: Fastify `5.12.1`, `@fastify/rate-limit` `10.3.0`, `pg`
`8.23.0` and `sharp` `0.35.4`.

## First PR run is a lock proposal, not a passing test

The workflow pins the public official Node and PostGIS images by digest. It
validates the exact four-entry manifest with networking disabled. If the lock is
missing, a clean GitHub-hosted Node container runs npm in `--package-lock-only`
mode with lifecycle scripts and audit disabled. It validates the proposed lock's
basic structure, prints its SHA-256 and base64 in the CI log, then **intentionally
fails before installing or executing test dependencies**. The proposal is not a
fixed dependency tree until committed.

An agent or reviewer must retrieve the proposed lock text from the log, verify the
actual full transitive versions, registry-only tarball origins, integrity hashes,
platform packages and fit for the four exact direct versions, and commit it at
`tools/stray-map-pilot/ci-fixture/package-lock.json`. This is an engineering
review step; no new human-approval requirement is implied. `verify-lock.cjs`
enforces structural policy but does not replace that review. The lock should come
from this clean public-registry fixture, not from a Mac runtime capture or the
unavailable original app source. A subsequent PR run validates the committed
lock offline, uses `npm ci --ignore-scripts`, and only then runs the probes.

Cherry-picking this commit into the existing PR can start the **proposal-only**
run. Expect its check to fail intentionally and do not interpret it as a test
failure or pass. After an agent or reviewer verifies and commits the lock, a new
PR run can attempt the actual probes. The workflow has not been run on GitHub;
public-image digest availability, anonymous sparse checkout of the PR merge SHA,
lock generation, actual dependency compatibility and all probe results remain
unverified. GitHub workflow syntax was checked locally only.

## Isolation boundaries

- Only GitHub-hosted `ubuntu-24.04` pull-request events for the public EClaw repo
  are accepted. The workflow has `permissions: {}` and does not use checkout,
  repository secrets, OIDC, deployment, or a GitHub API token. It fetches only
  the public `tools/stray-map-pilot` and `tools/stray-map-intake` paths by the
  exact PR SHA, with credential helpers and Git hooks disabled.
- The test dependency manifest and lock validator are read-only in their checks;
  npm configuration from the fixture and container users is excluded. Direct
  dependencies must be exact. After lock review, every locked tarball must use
  `https://registry.npmjs.org`, have a SHA-512 integrity and have no local/file,
  Git, credential-bearing, query-string or link resolution. Dependency lifecycle
  scripts are disabled. The npm install runs only on the hosted runner.
- The scope probe has no network. The mounted PostgreSQL probe runs on a fresh
  Docker `--internal` network containing only the disposable PostGIS container
  and probe; no port is published. Its exact DSN uses a synthetic database and
  synthetic password, checks private DNS and the connected server/client IP,
  database, role and PostgreSQL major before any schema write. Source fetches are
  mocked and global fetch fails closed. The `/app` fixture dependencies and the
  repo test files are mounted read-only into both test containers. No secrets are
  passed to them, and no production database is configured. Docker internal
  networking blocks external egress; host-network isolation still needs hosted
  validation and is not claimed as an absolute security boundary.
- The tests are meant to cover default-disabled and bad-setting behavior, true
  facility mount, valid synthetic image, exact source conditions, outage,
  withdrawal, rollback, facility 400/404/503/429 and intake 413/415 behavior.
  The synthetic verifier callbacks test role separation but are not proof of
  GitHub OIDC; run the existing OIDC verification suite separately.
