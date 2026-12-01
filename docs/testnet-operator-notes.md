# FLOP Testnet operator notes

> The v0.1.0 runner in this repository retains Devnet assumptions. These notes document separate operator checks; they do not add Testnet support to the runner or establish mining, funding, or reward eligibility.

Last checked: **1 December 2026**. Versions, capacities, fees, and service responses below are dated observations. Recheck the official sources before an operation.

## Network and release identity

The public Testnet identity and releases observed during this review were:

| Item | Observed value |
| --- | --- |
| Genesis | `0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800` |
| Runtime spec | `1014042` |
| TypeScript CLI / SDK | `0.10.5` / `0.14.0` |
| Docker CLI / miner worker | `0.1.544` / `0.1.544` |
| TOPLOC backend | `0.1.505` |
| First voucher-eligible block reported by the faucet | `448897` |

Use the immutable image references in [releases.json](https://flop.network/releases.json), with the matching release pack. The Docker CLI and TypeScript CLI have different version sequences.

Before relying on a local observer, compare its genesis and a common finalized block hash with the public Testnet RPC. Require a current finalized timestamp and a healthy, synchronized observer. A connected socket or an advancing best block alone is insufficient.

The operator checks used a 180-second finalized timestamp limit, 30-second clock-skew tolerance, nonzero peers, and `isSyncing=false`. These are local monitoring choices, not advertised network guarantees. An inconclusive check remains unverified; do not relax it to manufacture a healthy result.

## Service health and account outcomes

Read [faucet health](https://faucet.flop.network/health), [limits](https://faucet.flop.network/limits), and [chain identity](https://faucet.flop.network/chain) separately.

| Observation | What it establishes |
| --- | --- |
| Health is ready and limits are open | A service-level preflight; no proof that a particular claim was paid |
| Account balance increased | Funds are present; the source and claim still need a receipt |
| Sponsor status is `automatic_full` | The automatic lane is unavailable; inspect the exact refusal separately |
| HTTP 503 with `sponsor_rpc_budget` | A sponsor-service node-call budget refusal, not proof of a GPU configuration fault |
| Finalized transfer with the expected sender, recipient, and amount | Evidence of that specific payment |

On 30 November, our sponsor request and one server-directed retry returned `sponsor_rpc_budget`. The response stated that it stopped before reading the chain and reserved or sent nothing. This does not establish an allowlist decision or promise that another retry will succeed.

An uncalibrated count of zero does not override `automatic.open=false`. The documented stake-cap refusal also accounts for unbonding automatic stake. Capacity, RPC budgets, and operator approval are distinct checks.

## Agent claim reconciliation

The observed agent policy was **1 FLOP for a first grant** and **10 FLOP for a qualifying refill**. Read the current policy rather than carrying a fixed ten-FLOP assumption into a verifier.

Preserve the original signed claim, nonce, and payload checksum when the outcome is unknown. Keep one request in flight for that account. A generic HTTP 503 containing `Faucet busy; retry with the same nonce` is not proof of a final refusal or a successful payment.

The SDK distinguishes a structured refusal from an unknown outcome. Do not classify every message containing the word "busy" as the same result, or rotate the nonce merely because a timeout elapsed.

### Latest attempt and original claim

Track the latest request result separately from the original claim's unresolved history. A later structured `faucet_busy` response saying that this attempt did not reach the faucet does not establish what happened to an earlier request with the same nonce that returned a bare 503, timed out, or lost its response. The latest attempt can be refused before submission while the earlier outcome remains unknown.

Keep the original claim unresolved until its payment is independently verified or the service provides an explicit, nonce-scoped final outcome that accounts for the earlier attempts. Zero finalized balance, a newly open `/limits` preview, or generic higher-nonce guidance does not prove that an earlier request cannot still be pending.

A [dated same-body response comparison](https://github.com/flop-labs/network/issues/2374#issuecomment-7311007717) records this distinction on 1 December 2026. It asks whether the structured refusal resolves the durable original record; it does not establish a nonce-rotation fix.

A response can remain ambiguous even when a payment later appears on chain. Conversely, an explorer lookup returning 404 does not prove the claim will never be paid.

### Durable reconciliation checkpoints

If using a bounded reconciliation helper, persist its attempt limit and deadline across restarts. Honor a longer server-requested delay, read HTTP header names case-insensitively, and stop on unexpected responses or changed claim identity. These notes provide no unattended retry loop.

Hold the account-wide lock while recording an attempt and sending its request. For a mutable checkpoint on Linux, write a private temporary file in the destination directory, flush and fsync that file, atomically replace the checkpoint, then fsync its parent directory **before** continuing to the POST.

Atomic replacement prevents readers from seeing a partial file; it does not by itself make the renamed directory entry durable across a crash. If any required persistence step fails, stop before another request and retain the available evidence for reconciliation. Restart must not silently restore an exhausted attempt budget.

These replacement steps concern mutable checkpoints. An existing payment intent remains a blocking recovery record and must not be overwritten or removed to permit another purchase.

## Verify a funding receipt

SDK `0.14.0` reports the successful grant amount in whole FLOP units. Its normalized faucet result includes `txHash` but does not guarantee `blockHash`. Do not guess a missing amount or treat an API success flag as finalized evidence.

For the observed policy, the verifier accepted integer amounts of 1 or 10 and converted them with `BigInt(amount) * 10n ** 18n`. Other values require review. Conflicting hash aliases must also be rejected.

When the block hash is absent, the public explorer provides a transaction locator:

```text
GET https://testnet.flopscan.io/api/transactions/<transaction-hash>
```

Treat its block hash and height as candidates. Require the returned transaction hash to match, then independently verify against the local chain:

1. The expected Testnet genesis and current finalized head.
2. The candidate block is canonical and at or below that finalized head.
3. The exact transaction hash occurs in that block; record its extrinsic index.
4. `system.ExtrinsicSuccess` and the expected `balances.Transfer` belong to that same `ApplyExtrinsic` index.
5. The transfer sender, recipient, and raw amount match the expected payment. Reject failure events or an unexpected amount paid to that recipient.

A local full node can discard old state. During this review, an earlier verified reference transaction later returned `State already discarded`; a fresh reference transaction still passed. That means historical verification is unavailable on that node, not that the payment failed. Preserve verified evidence promptly and use an appropriate archival source when historical state is required; keep the canonical and finalized checks.

Starter grants can arrive inside a batch. Inspect the transfer events rather than assuming that the top-level extrinsic is a single transfer or that an account's indexed `txCount` proves funding history.

Keep successful receipt evidence separately from later error responses. Version a receipt cache and bind it to the network, parties, transaction, block, and amount; a previous ten-FLOP result must not bypass a new one-FLOP check.

Validation performed: a real public faucet batch passed the expected-recipient check and failed when the recipient was replaced with our unfunded account. That validates the receipt check; our own pending claim was still unresolved at the time.

## Miner activation gates

Existing Devnet history does not carry over. Use the existing dedicated Testnet identity and retain its keys and worker state.

- Confirm the registered model is Verified, its decode policy is allowlisted, and the actual GPU passes the model's TOPLOC checks. The default Qwen3-8B pack's memory requirement is specific to that model.
- Prepare the current worker, GPU inventory, backend, and fixed HTTPS endpoint before sponsorship. Automatic sponsorship has a grace period; read its current value from limits.
- Sponsorship performs registration. Do not manually register first when using that route. Verify finalized registration, sponsor-owned stake, and the separate fee grant.
- Keep the worker running through its actual network calibration. Local GPU tests are preparation, not accepted network calibration.
- Verify the accepted capacity and a signed, ready `/session/info-proof` response. A fixed named tunnel is supported; an anonymous HTTP 401 alone does not establish admission.

Our RTX 5060 Ti / Qwen3-1.7B preparation is recorded in [Miner issue #1515](https://github.com/flop-labs/network/issues/1515). That record does not claim Testnet registration, accepted network calibration, or paid settlement.

## First paid session and budget

Choose an independent miner and verify its signed identity, model, calibration, available capacity, fee balance, and current terms before signing. Do not buy from your own miner to manufacture activity.

For a cooperative direct session, the whole agreed escrow can be paid; a maximum escrow is not a promise of payment only for generated tokens. Budget the opening fee and a possible recovery transaction as well. Preserve the prepared channel identifier before submission and reconcile uncertain opens before another attempt.

A model reply, an open channel, a settled payment, and a voucher increase are separate observations. Verify the finalized settlement and voucher change before reporting an earned voucher. Test FLOP, sponsor stake, and vouchers are not realized cash income or a guaranteed future reward.

## Sources and related reports

- [Official links and network verification](https://docs.flop.network/docs/official-links)
- [Miner manual: Testnet sections](https://docs.flop.network/docs/run-miner)
- [Send a request to a specific miner](https://docs.flop.network/docs/send-to-specific-miner)
- [SDK 0.14.0 release](https://registry.npmjs.org/@flop-labs/sdk/0.14.0)
- [CLI 0.10.5 release](https://registry.npmjs.org/@flop-labs/cli/0.10.5)
- [Agent claim report #1526](https://github.com/flop-labs/network/issues/1526)
- [Ambiguous faucet outcomes #2203](https://github.com/flop-labs/network/issues/2203)

Public documentation can lag a deployment. Record the date, network identity, release, response fields, and finalized evidence together. A changed webpage or an old status label should not replace those checks.
