#!/bin/sh
# Every check for the Stray Map web page except the feedback end-to-end test, which needs its own PostgreSQL
# (see ../stray-map-feedback/README.md). Run from the repository root. Needs backend dependencies, a local
# Google Chrome, and network access to cdn.jsdelivr.net for the map library.
set -eu
NODE_PATH="${NODE_PATH:-$PWD/backend/node_modules}" exec node --test --test-concurrency=1 \
    backend/tests/stray-map-web/bridge.test.cjs \
    backend/tests/stray-map-web/select-batch.test.cjs \
    backend/tests/stray-map-i18n/verify.cjs \
    backend/tests/stray-map-web/ui.test.cjs \
    backend/tests/stray-map-web/report.test.cjs
