# Durable single-turn reference for FLOP Testnet

This is the source-reviewed implementation staged on Coinisan's existing server.
It is an operator reference, not a general installer. The paid path has **not**
been executed: the Agent remains unfunded and no earnings are claimed.

## What has been checked

On 2026-12-01, a wallet-free live dry run at finalized block 490356 verified the
independent miner's signed offer, challenge-bound readiness, registry model,
admission, capacity, runtime and opening-fee quote. The result was ineligible
because the Agent balance was zero. Source review was independent of the authoring
pass. A live host-lock contention check refused a second launcher with exit 75.
Five isolated marker tests also confirmed that existing intent contents are not
opened or read in dry mode.

These checks do not prove wallet unlock, force acknowledgement, paid inference,
cooperative/force settlement or a voucher increase. Those still need a real,
funded run and independent finalized-chain verification.

## Files and dependencies

- `agent-one-turn.mjs` uses `@flop-labs/sdk@0.14.0` and its installed Polkadot dependencies.
- `coinisan-run.sh` is the exact deployment-specific host launcher. Its paths,
  existing Agent address, app directory and image-pin file belong to the current
  Coinisan server. Inspect and adapt a separate copy for another deployment.
- The script intentionally pins Testnet genesis, runtime 1014042, one independent
  miner, model identity and the local observer RPC. Changed conditions must fail
  closed and be reviewed; stale constants are not a reason to bypass a guard.

Do not commit a keystore, password file, signed faucet body or session state.
The stored intent contains a private session seed, even though its channel ID is public.

## Durable order

1. Verify the signed miner offer/readiness and finalized model/admission/capacity.
2. Check fresh finalized state, actual force-open arguments, floor, fees and free
   balance. SDK spend freshness remains enforced.
3. Unlock the existing matching Agent only in explicit execute mode.
4. Await `onPrepared`: create the intent exclusively, mode 0600, then fsync the
   file and its directory **before** allowing the SDK to submit force-open.
5. Await `onVerified`: persist the verified receipt and settlement claim before
   the SDK emits its payment acknowledgement. Do not swallow a persistence error.
6. Retain the result and independently verify finalized settlement and voucher delta.

Native CLI 0.10.5 does not wire these persistence callbacks. Its plain
`session run` command is not equivalent to this durable wrapper.

## Default dry mode and single-purchase guard

The launcher defaults to `--dry-run`. It does not mount the Agent keystore or
password and mounts session state read-only. The JS uses only lstat to detect an
existing intent; it does not read its private session seed in this mode.

The same persistent host `claim.lock` is held while the foreground Docker client
runs. The container name and state directory are fixed. Any existing intent,
including an incomplete record, refuses another purchase. The fixed container
name adds protection if a Docker client disconnects while its container continues.

`--execute` is an explicit one-purchase operation. It requires a funded Agent,
fresh gates and the existing encrypted sr25519 keystore. No session retry loop,
faucet request, new wallet or claim-nonce change is implemented here.

## Budget meaning

This reference proposes one real v2 chat turn, 128 output tokens, 1200 seconds and
0.3 test FLOP escrow. At the observed dry-run block, the force floor was
0.285119047612296 FLOP, the opening quote was 0.008436141525 FLOP, and the
free-balance requirement including a 0.05 reserve was 0.358436141525 FLOP.

All values must be recalculated immediately before opening. The 0.5 FLOP gate is
a **preflight ceiling**, not a hard cap on inclusion-time or SDK recovery fees.
Escrow is not a promise that unused funds will be refunded: cooperative settlement
may pay the full escrow. The reserve is retained for recovery, not a fixed fee.

## Interrupted or unknown outcome

Keep the original intent, receipt and claim. Reconcile its original channel and
finalized terminal events. An existing marker must not be deleted merely to make
another purchase pass. The wrapper deliberately does not implement a restart
recovery command or authorize a replacement purchase.

A successful HTTP response, dry run or recorded cooperative result is not itself
proof of voucher earnings. Verify the actual finalized settlement and voucher
balance increase independently.

Related operator notes: [Testnet operating notes](../../docs/testnet-operator-notes.md).
