#!/bin/sh
set -eu
backend/tests/stray-map-i18n/preflight.sh
NODE_PATH=${NODE_PATH:-/Users/hank/Desktop/Project/EClaw/backend/node_modules} node --test --test-concurrency=1 backend/tests/stray-map-i18n/verify.cjs backend/tests/stray-map-i18n/pages.cjs
