#!/usr/bin/env bash
set -euo pipefail

POSTGRES_PASSWORD=ci_fixture_only SESSION_SECRET=ci_fixture_only \
  APP_ORIGIN=https://monitoring.example.test SITE_ADDRESS=monitoring.example.test \
  docker compose config --quiet
POSTGRES_PASSWORD=ci_fixture_only SESSION_SECRET=ci_fixture_only \
  APP_ORIGIN=https://monitoring.example.test SITE_ADDRESS=monitoring.example.test \
  docker compose -f docker-compose.yml -f deploy/collection-production.compose.yml config --quiet
docker build --target runtime -t monitoring-ci:runtime .
docker build --target proxy -t monitoring-ci:proxy .

docker run --rm -i --entrypoint sh monitoring-ci:runtime -s <<'CHECK'
set -eu
test -f dist/apps/api/src/server.js
test -f dist/apps/worker/src/main.js
test -f dist/src/storage/schema/run-migrations.js
CHECK
