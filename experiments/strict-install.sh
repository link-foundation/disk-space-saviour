#!/usr/bin/env bash
# Run with Node 22.0.0 and its bundled npm on PATH. Exercise consumer
# resolution outside the repository, without devDependencies or a lockfile.
set -eu
test "$(node -v)" = v22.0.0
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
npm pack --silent --ignore-scripts --pack-destination "$work"
cd "$work"
echo '{"private":true}' > package.json
npm install --engine-strict --ignore-scripts --no-audit --no-fund ./*.tgz
node node_modules/disk-space-saviour/bin/dss.js --version
