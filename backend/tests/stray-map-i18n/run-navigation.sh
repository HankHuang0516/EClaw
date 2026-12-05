#!/bin/sh
set -eu
backend/tests/stray-map-i18n/preflight.sh
NODE_PATH=${NODE_PATH:-/Users/hank/Desktop/Project/EClaw/backend/node_modules} node backend/tests/stray-map-web/navigation.cjs
