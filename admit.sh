#!/usr/bin/env bash
# The admission controller, in its simplest possible form.
# In production this is a service watching Redis and Postgres load.
# Here it is a loop that raises the threshold every 15 seconds.
set -euo pipefail

for threshold in 5000 20000 60000 150000 400000 1000000; do
  echo "admitting up to $threshold"
  npx wrangler kv key put --binding QUEUE_STATE threshold "$threshold" --remote
  sleep 15
done
