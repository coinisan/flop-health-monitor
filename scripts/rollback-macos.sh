#!/bin/bash
set -euo pipefail
if [[ "$(uname -s)" != "Darwin" ]]; then echo 'ERROR: macOS is required.' >&2; exit 1; fi
UID_NUM="$(id -u)"
NEW='com.coinisan.flop-monitor'
OLD='com.coinisan.flop-health'
OLD_PLIST="$HOME/Library/LaunchAgents/$OLD.plist"
if launchctl print "gui/$UID_NUM/$NEW" >/dev/null 2>&1; then
  launchctl bootout "gui/$UID_NUM/$NEW"
fi
launchctl disable "gui/$UID_NUM/$NEW"
if [[ -f "$OLD_PLIST" ]]; then
  launchctl enable "gui/$UID_NUM/$OLD"
  if ! launchctl print "gui/$UID_NUM/$OLD" >/dev/null 2>&1; then
    launchctl bootstrap "gui/$UID_NUM" "$OLD_PLIST"
  fi
  echo 'PASS: Legacy monitor restored.'
else
  echo 'No legacy monitor found. New monitor disabled.'
fi
echo 'No source files, state, credentials or logs were deleted.'
