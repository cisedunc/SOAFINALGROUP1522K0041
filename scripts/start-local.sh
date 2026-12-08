#!/usr/bin/env bash
# Start every backend service locally (no Docker), each logging to /tmp/<service>.log.
# Needs Postgres on :5432. Extra env vars are passed through.
cd "$(dirname "$0")/.."
pgrep -f "node services/[a-z]" | xargs -r kill 2>/dev/null; sleep 1
for s in account menu order notification inventory kitchen report gateway; do
  nohup node services/$s/src/index.js > /tmp/$s.log 2>&1 &
done
sleep 2
curl -s localhost:8080/health; echo
