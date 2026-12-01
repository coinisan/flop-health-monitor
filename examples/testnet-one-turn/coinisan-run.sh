#!/usr/bin/env bash
set -euo pipefail
umask 077
mode="${1:---dry-run}"
if [ "$#" -gt 1 ] || { [ "$mode" != "--dry-run" ] && [ "$mode" != "--execute" ]; }; then
  echo "Usage: run.sh [--dry-run|--execute]" >&2
  exit 64
fi
base=/opt/coinisan-flop-testnet
bundle="$base/agent-first-session-v1"
exec 9>"$base/agent-claim-state/claim.lock"
if ! flock -n 9; then
  echo "WAIT: Existing Agent operation holds the wallet lock" >&2
  exit 75
fi
image="$(cat "$base/image-pin.txt")"
args=(--rm -i --name coinisan-flop-agent-first-session-v1 --pull=never --network=host
  --cpus=1 --memory=1g --cap-drop=ALL --security-opt=no-new-privileges --read-only
  --tmpfs /tmp:rw,noexec,nosuid,size=16m
  -v "$base/app-0.10.5.1CpUbz9W:/app:ro" -w /app)
node_args=(--input-type=module - --agent 5En7nx4nCjs7LZQkxh2Y3q52DbMvXCWftNP2K13rJsTgtyo6 --state-dir /session-state)
if [ "$mode" = "--dry-run" ]; then
  args+=(-v "$bundle/state:/session-state:ro")
  exec docker run "${args[@]}" "$image" timeout 150s node "${node_args[@]}" < "$bundle/agent-one-turn.mjs"
else
  args+=(-v "$bundle/state:/session-state:rw"
    -v "$base/private/agent.json:/private/agent.json:ro"
    -v "$base/private/agent.password:/private/agent.password:ro")
  node_args+=(--execute --keystore /private/agent.json --password-file /private/agent.password)
  exec docker run "${args[@]}" "$image" node "${node_args[@]}" < "$bundle/agent-one-turn.mjs"
fi
