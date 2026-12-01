# FLOP Health Monitor

An **unofficial**, dependency-free FLOP Devnet health monitor, developed by Coinisan. It checks the Faucet, Explorer, and Gateway health APIs and maintains a small persistent outage/recovery state. No wallet, keys, FLOP tokens, or enrollment permissions are required.

**This is a network monitor, not a validator, miner, or paid inference agent.** It does not earn rewards or establish eligibility for airdrops.

## Testnet operator notes

[Read the dated Testnet operator notes](docs/testnet-operator-notes.md) for claim reconciliation, finalized payment verification, and miner activation checks.

The v0.1.0 runner retains Devnet assumptions. These notes do not add Testnet support to the runner.

## Features

- Five-minute macOS `launchd` schedule with an idempotent, reversible installation script.
- Checks Faucet (`indexer.ok`), Explorer, and Gateway (network, genesis and sync status).
- Two consecutive failures to confirm an outage, two consecutive passes to confirm recovery.
- Failure streaks reset after gaps longer than 12 minutes.
- Private, size-bounded JSON Lines log (2 MiB per segment, three retained segments); a single overwritten `last-run.log` captures the most recent process diagnostics without unbounded stdout growth.
- Persistent incident IDs and state. No automatic wallet requests, faucet funding, or API enrollment.
- Optional Telegram support **disabled by default**; it reads a separate private admin configuration and bot token from macOS Keychain. Enable only after testing it in your environment.
- Node.js built-in test suite; no npm dependencies.

## Requirements

- macOS with a signed-in user session, Node.js 22+, active internet access.
- Linux supports manual execution (`node src/monitor.mjs --once`) but the installer is macOS-only.

## Local dry run

```sh
npm test
node src/monitor.mjs --dry-run
```

## macOS installation (safe migration)

Keep this repository in a folder you control, for example an external APFS SSD. The installer copies the **runtime** to your internal `~/Library/Application Support/Coinisan-FLOP/monitor/app-0.1.0` so it keeps running if the external SSD disconnects. Runtime state, configuration, and logs stay on the internal drive.

```sh
bash scripts/install-macos.sh --migrate
```

The script runs unit tests, validates the new monitor, registers the new `com.coinisan.flop-monitor` LaunchAgent, then disables the old `com.coinisan.flop-health` LaunchAgent if present. The old plist, code, and logs are preserved. For a non-migrating side-by-side install, omit `--migrate`.

Inspect status:

```sh
launchctl print "gui/$(id -u)/com.coinisan.flop-monitor" | grep -E 'state =|runs =|last exit code ='
node "$HOME/Library/Application Support/Coinisan-FLOP/monitor/app-0.1.0/src/monitor.mjs" --status
tail -n 5 "$HOME/Library/Logs/Coinisan-FLOP/monitor.jsonl"
tail -n 12 "$HOME/Library/Logs/Coinisan-FLOP/last-run.log"
```

The one-shot process normally exits after each check. Exit code `1` means some FLOP endpoints were degraded, not that `launchd` crashed. Exit code `2` indicates a Telegram notification failure; exit code `3` indicates a monitor internal failure. The monitor and Telegram each require further verification in the target macOS environment; a successful unit test is not proof of sustained uptime.

Rollback to the preserved old scheduler without deleting any files:

```sh
bash scripts/rollback-macos.sh
```

## Telegram (optional, intentionally off)

The installer creates a private configuration with Telegram **disabled**:

`~/Library/Application Support/Coinisan-FLOP/monitor/config.json`

For users who already paired their private admin chat into `~/.flop-coinisan/telegram-admin.json`, the notifier can use the bot token stored as `com.coinisan.flop.telegram.bot-token` in macOS Keychain. Do not enable live alerts before validating the administrator chat, token access from `launchd`, and outage/recovery deduplication. If an HTTP response is lost, Telegram cannot provide exactly-once delivery guarantees.

The bot `@FLOPAlertsbot` is a community bot; not an official FLOP Labs service. The public repository contains no bot token, chat ID, personal keystore or environment secrets.

## Known operational limitations

- `launchd` LaunchAgents run only in a signed-in user session. FileVault prompts at boot may prevent unattended startup after a power outage.
- If the Mac is asleep, powered off, logged out, or offline, a local monitor cannot send an alert. A remote heartbeat checker would be needed to detect the monitor's own downtime.
- Public endpoints are owned by FLOP and may be temporarily unavailable. Explorer head lag is recorded but not currently treated as an outage by itself.
- Gateway Agent enrollment, inference, settlement and validator participation are **outside the scope** of this monitor.

## Security

Do not commit private files or screenshots with seed phrases, bearer tokens, chat IDs, session keys, or user-specific information. Review `git status` and staged diffs before publishing. The installer never reads the FLOP wallet and does not perform token operations.

## License

MIT
