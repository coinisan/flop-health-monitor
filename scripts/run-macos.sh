#!/bin/bash
# This file is invoked by launchd. Retain only the most recent textual run;
# structured history lives in size-bounded monitor.jsonl.
set -euo pipefail
if [[ $# -ne 3 ]]; then echo 'ERROR: Invalid launch arguments.' >&2; exit 3; fi
NODE="$1"
SCRIPT="$2"
LOGDIR="$3"
mkdir -p "$LOGDIR"
exec "$NODE" "$SCRIPT" --once > "$LOGDIR/last-run.log" 2>&1
