#!/bin/bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then echo 'ERROR: macOS is required.' >&2; exit 1; fi
if [[ "${1:-}" != "--migrate" && -n "${1:-}" ]]; then echo 'Usage: bash scripts/install-macos.sh [--migrate]' >&2; exit 2; fi

REPO="$(cd "$(dirname "$0")/.." && pwd -P)"
BASE="$HOME/Library/Application Support/Coinisan-FLOP/monitor"
APP="$BASE/app-0.1.0"
CONFIG="$BASE/config.json"
LOGS="$HOME/Library/Logs/Coinisan-FLOP"
LABEL='com.coinisan.flop-monitor'
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LEGACY='com.coinisan.flop-health'
LEGACY_PLIST="$HOME/Library/LaunchAgents/$LEGACY.plist"
UID_NUM="$(id -u)"
NODE="$(command -v node || true)"

if [[ -z "$NODE" ]]; then echo 'ERROR: Node.js 22+ is required.' >&2; exit 1; fi
NODE_MAJOR="$($NODE -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR < 22 )); then echo 'ERROR: Node.js 22+ is required.' >&2; exit 1; fi

printf '=== TEST SOURCE ===\n'
(cd "$REPO" && "$NODE" --test)

printf '\n=== INSTALL ISOLATED MONITOR APP ===\n'
mkdir -p "$BASE" "$LOGS" "$HOME/Library/LaunchAgents"
chmod 700 "$BASE"
if [[ -L "$APP" ]]; then echo 'ERROR: Existing app path is a symlink.' >&2; exit 1; fi
if [[ -e "$APP" ]]; then
  if ! cmp -s "$REPO/src/core.mjs" "$APP/src/core.mjs" || ! cmp -s "$REPO/src/monitor.mjs" "$APP/src/monitor.mjs" || ! cmp -s "$REPO/scripts/run-macos.sh" "$APP/scripts/run-macos.sh"; then
    echo 'STOP: Existing installed app differs. No files were overwritten.' >&2
    exit 1
  fi
  echo 'Existing app matches release; preserving it.'
else
  STAGE="$BASE/.staging-$$"
  mkdir -p "$STAGE/src" "$STAGE/scripts"
  cp "$REPO/scripts/run-macos.sh" "$STAGE/scripts/"
  cp "$REPO/src/core.mjs" "$REPO/src/monitor.mjs" "$STAGE/src/"
  cp "$REPO/package.json" "$STAGE/"
  mv "$STAGE" "$APP"
  echo 'Installed source under private macOS Application Support.'
fi

if [[ -L "$CONFIG" ]]; then echo 'STOP: Config path is a symlink.' >&2; exit 1; fi
if [[ ! -e "$CONFIG" ]]; then
  (umask 077; printf '{"telegram":{"enabled":false}}\n' > "$CONFIG")
  echo 'Created private configuration (Telegram disabled).'
else
  echo 'Preserved existing configuration.'
fi

printf '\n=== ONE READ-ONLY-TO-NETWORK PROBE ===\n'
set +e
"$NODE" "$APP/src/monitor.mjs" --once
CHECK_RC=$?
set -e
if (( CHECK_RC > 1 )); then echo 'ERROR: Monitor failed internally; legacy service was not changed.' >&2; exit 1; fi
if [[ ! -s "$LOGS/monitor.jsonl" ]]; then echo 'ERROR: Missing health log; legacy service was not changed.' >&2; exit 1; fi

printf '\n=== INSTALL LAUNCHAGENT ===\n'
STAGE_PLIST="$BASE/.launchagent-$$.plist"
cat > "$STAGE_PLIST" <<PLIST_END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$APP/scripts/run-macos.sh</string>
    <string>$NODE</string>
    <string>$APP/src/monitor.mjs</string>
    <string>$LOGS</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>300</integer>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>/dev/null</string>
</dict>
</plist>
PLIST_END
plutil -lint "$STAGE_PLIST"
if [[ -L "$PLIST" ]]; then echo 'STOP: LaunchAgent is a symlink.' >&2; exit 1; fi
if [[ -e "$PLIST" ]]; then
  if ! cmp -s "$STAGE_PLIST" "$PLIST"; then echo 'STOP: Existing LaunchAgent differs; nothing overwritten.' >&2; exit 1; fi
  echo 'Existing LaunchAgent matches release.'
else
  cp "$STAGE_PLIST" "$PLIST"
fi
if ! launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then
  launchctl enable "gui/$UID_NUM/$LABEL"
  launchctl bootstrap "gui/$UID_NUM" "$PLIST"
fi
if ! launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then echo 'ERROR: New LaunchAgent is not registered; legacy remains unchanged.' >&2; exit 1; fi

# Confirm the new scheduler can actually invoke the isolated app before
# disabling the previous scheduler. A DEGRADED endpoint is still a valid run.
RUN_START="$(date +%s)"
launchctl kickstart "gui/$UID_NUM/$LABEL" >/dev/null
NEW_RUN_OK=0
for attempt in $(seq 1 30); do
  if [[ -s "$LOGS/last-run.log" ]]; then
    FILE_MTIME="$(stat -f '%m' "$LOGS/last-run.log")"
    if (( FILE_MTIME >= RUN_START )) && grep -q '^FLOP_MONITOR:' "$LOGS/last-run.log"; then
      NEW_RUN_OK=1
      break
    fi
  fi
  sleep 1
done
if (( NEW_RUN_OK != 1 )); then
  echo 'ERROR: New LaunchAgent did not produce a valid run; legacy service was NOT changed.' >&2
  tail -n 10 "$LOGS/last-run.log" 2>/dev/null || true
  exit 1
fi

echo 'PASS: New FLOP monitor ran successfully under launchd.'

if [[ "${1:-}" == "--migrate" ]]; then
  printf '\n=== DISABLE LEGACY SERVICE (PRESERVE ITS FILES) ===\n'
  if [[ -e "$LEGACY_PLIST" ]]; then
    launchctl disable "gui/$UID_NUM/$LEGACY"
    if launchctl print "gui/$UID_NUM/$LEGACY" >/dev/null 2>&1; then
      launchctl bootout "gui/$UID_NUM/$LEGACY"
    fi
    echo 'PASS: Old scheduler disabled. Its plist, code, and logs remain untouched.'
  else
    echo 'No legacy LaunchAgent file found. Nothing to migrate.'
  fi
fi

printf '\n=== HEALTH MONITOR SUMMARY ===\n'
launchctl print "gui/$UID_NUM/$LABEL" | grep -E 'state =|runs =|last exit code =' || true
"$NODE" "$APP/src/monitor.mjs" --status
printf 'Telegram remains disabled until explicitly enabled.\n'
printf 'Run: tail -n 3 "%s/monitor.jsonl"\n' "$LOGS"
printf 'Latest diagnosis: tail -n 12 "%s/last-run.log"\n' "$LOGS"
printf 'Rollback: bash "%s/scripts/rollback-macos.sh"\n' "$REPO"
