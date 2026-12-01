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

A later dry run of this onboarding revision on the same date, at finalized block
513672, verified the current 3.5 FLOP signed regular offer as identity evidence and
applied the separately authorized 0.35 FLOP force-session scope. The Agent was still
unfunded: eligible=false, with no intent or channel created. The revision also
passed 36 pure-mock checks covering the scope boundaries, retained signature/proof
guards and persistence ordering; those tests did not access a wallet or network.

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

## Operator-authorized first-grant exception

On 2026-12-01 at 07:12 UTC, the no201 operator [confirmed the one-off onboarding
exception for Coinisan](https://github.com/flop-labs/network/issues/1884#issuecomment-7303762199).
The 3.5 FLOP minimum applies to regular on-demand offers. The operator separately
welcomed one short first-grant force session below 0.5 FLOP escrow on no201:
1200 blocks, one turn and at most 128 output tokens.

This revision binds that exception to the existing Coinisan Agent
`5En7nx4nCjs7LZQkxh2Y3q52DbMvXCWftNP2K13rJsTgtyo6`, the specific no201 account,
endpoint and Qwen3-1.7B model. It does not accept or submit the 3.5 FLOP regular
offer; that signed offer still binds the miner/enclave identity. The real force
floor, fresh capacity, fees and balance must pass independently. The authorization
reference is retained in the preflight result and private intent.

Before execution, the operator must independently confirm the first 1 FLOP grant
and that this Agent has no previous paid channel or voucher gain. This remains an
external execution gate; the wrapper alone does not establish grant provenance.
Other deployments need their own current permission and scope review.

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

This revision proposes one real v2 chat turn, 128 output tokens, 1200 seconds
(which must equal 1200 blocks at the pinned runtime) and 0.35 test FLOP escrow.
At dry-run block 513672, the force floor was 0.285119047612296 FLOP, the opening
quote was 0.008656889133392249 FLOP, and the free-balance requirement including a
0.05 reserve was 0.408656889133392249 FLOP.

For historical comparison, the earlier block 490356 dry run used 0.3 FLOP escrow,
a 0.008436141525 FLOP opening quote and a 0.358436141525 FLOP balance requirement.
Those earlier figures are not the current revision's execution budget.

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

## Recovering a lost force-open confirmation

A transaction watcher can lose confirmation after the original force-open has
finalized. The [community investigation by vibeman247](https://gist.github.com/vibeman247/5366c384b79ff8a8f907ec137516b2d4)
prompted a comparison with the installed SDK 0.14.0. This wrapper now reconciles
that original submission within the same running invocation before returning to
the SDK acknowledgement and receipt flow.

The original force-open is submitted once. Only the installed
`TransactionUnconfirmedError` enters this path; an explicit finalized failure
still stops. The durable intent also records the fresh pre-submission finalized
height and exact encoded call. One read-only pass inspects at most 256 local block
bodies within 60 seconds. It reads historical events only after locating the
original transaction hash.

Continuation requires the exact signed payer and call, same-phase
`ExtrinsicSuccess` and `ForceOpenRequested`, matching live channel identity,
session key, nonce, model, policy, escrow and SLA, and pinned runtime/freshness.
The event supplies the real acknowledgement deadline. Missing or pruned history,
expired channels and mismatched evidence leave the existing intent for review.
No replacement transaction is submitted.

The wrapper fsyncs `open-reconciled.json` and its directory before returning to
the stock SDK, then checks finalized freshness again. The record contains public
transaction evidence, not the private session seed. Existing receipt persistence
before payment ACK, the single-purchase marker, local RPC, miner authorization
and 0.35 FLOP scope remain in effect. This is not a restart recovery command.

### Focused validation

- 60 offline behavioral cases cover successful original-transaction continuation,
  exact identity/event binding, known failure, stale or pruned state, deadline
  bounds, single submission and persistence faults.
- Four independent integration cases execute the installed SDK's session flow,
  watcher error classes and force-open argument builder with mocked cryptography,
  chain, transport and persistence. They verify intent -> reconciliation evidence
  -> verified receipt -> ACK, plus three refusal paths before HTTP/inference.
- The existing 36 onboarding guard cases were rerun against this revision.
- The actual server's SDK imports and channel-ID/error-class interface passed a
  separate check with networking disabled and no wallet mounted.

Run the portable tests from this directory:

```sh
node original-open-recovery.test.mjs
node independent-sdk-flow-test.mjs ./agent-one-turn.mjs /path/to/installed/sdk/dist
```

The second command can omit the SDK path when `@flop-labs/sdk` is installed and
resolvable locally. These are offline checks; no test signs a real transaction,
buys inference or proves a voucher increase.

### Live dry-run evidence for this revision

On 2026-12-01, the staged revision passed the wallet-free public preflight at
finalized block **535266**: signed no201 readiness, identity, admission, capacity,
runtime and fee/floor checks succeeded. It remained ineligible to spend because
the Agent's free balance was **0**. The force floor was
0.017807539682118 FLOP and the quoted balance requirement including reserve was
0.409163078361501097 FLOP. These are observations, not a future price guarantee.

An earlier staged attempt stopped on the unchanged 16-second finalized-head
freshness guard (observed age 20.751 seconds). A subsequent diagnostic showed
5.93 seconds, eight peers and no syncing; the second dry run above then passed.
The freshness limit and RPC were not changed. No wallet was mounted, no channel
intent was created, and no transaction or inference request was submitted.
