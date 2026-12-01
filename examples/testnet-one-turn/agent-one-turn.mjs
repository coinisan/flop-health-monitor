#!/usr/bin/env node
/** One-off onboarding revision: source/dry validation only; paid execution untested.
 * Default: read-only public preflight; does not read/unlock the wallet or write state.
 * --execute: one SDK force session, only after fresh funding/budget/readiness gates.
 * HOST LAUNCHER MUST HOLD THE SAME PERSISTENT WALLET LOCK for the whole process.
 * SDK recovery may wait for chain deadlines and submit fees. The 0.5 FLOP check is
 * a preflight quote, NOT an enforceable total fee cap. No retry loop is added here.
 * Any existing intent permanently refuses another purchase in this state directory;
 * interrupted/unknown outcomes require independent finalized-chain reconciliation.
 * intent.nonce is the SDK's channel nonce. It is NOT the faucet claim nonce or the
 * account transaction nonce. This program never requests faucet funds or reuses its nonce.
 */
import assert from 'node:assert/strict';
import { constants as F } from 'node:fs';
import { lstat, mkdir, open, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { connectFlopApi, computeChannel as cc, runDirectSession,
  getDirectSessionDiagnostics } from '@flop-labs/sdk';
import { hexToU8a, u8aToHex } from '@polkadot/util';
import { decodeAddress } from '@polkadot/util-crypto';
import { Keyring } from '@polkadot/keyring';

const P = Object.freeze({
  genesis: '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800',
  rpc: 'ws://127.0.0.1:19944',
  miner: '5CuBAL9iwTyt15ZQA61oL9de2wZHzTmyCXTDkUjKhMdEhkvQ',
  endpoint: 'https://no201.flopnode202.shop', model: 'qwen/qwen3-1.7b',
  modelHash: '0x263622e42364eb7f21c7442027822c67cb37bb424232eff0803a0e9394e7d087',
  policyHash: '0x863c99fbfccf08487842655a10f1994e3c5f1f6f70f0fc9370285d7f912d8d9f',
  escrow: 350_000_000_000_000_000n,
  recoveryReserve: 50_000_000_000_000_000n,
  preflightCeiling: 500_000_000_000_000_000n,
  seconds: 1200, tokens: 128,
});
const ONBOARDING = Object.freeze({
  agent: '5En7nx4nCjs7LZQkxh2Y3q52DbMvXCWftNP2K13rJsTgtyo6',
  miner: '5CuBAL9iwTyt15ZQA61oL9de2wZHzTmyCXTDkUjKhMdEhkvQ',
  endpoint: 'https://no201.flopnode202.shop', model: 'qwen/qwen3-1.7b',
  durationBlocks: 1200n, maxTurns: 1, maxTokens: 128,
  maxEscrowExclusive: 500_000_000_000_000_000n,
  authorizationUrl: 'https://github.com/flop-labs/network/issues/1884#issuecomment-7303762199',
});
const { values: opt } = parseArgs({ strict: true, allowPositionals: false, options: {
  execute: { type: 'boolean', default: false }, agent: { type: 'string' },
  'state-dir': { type: 'string' }, keystore: { type: 'string' },
  'password-file': { type: 'string' },
}});
const json = value => JSON.stringify(value, (_key, v) => typeof v === 'bigint' ? v.toString() : v, 2);
const say = value => console.log(json(value));
const max = (a, b) => a > b ? a : b;
const same = (a, b) => u8aToHex(a) === u8aToHex(b);
const bare32 = x => { assert.match(x, /^[0-9a-f]{64}$/); return hexToU8a('0x' + x); };
const stateDir = opt['state-dir'];
let api, pair, intentWritten = false, savedIntent, preparedSubmission;

function privateStat(st, directory = false) {
  assert(directory ? st.isDirectory() : st.isFile(), 'Expected a regular private path');
  assert.equal(st.mode & 0o077, 0, 'Private paths must deny group/other access');
  if (process.getuid) assert.equal(st.uid, process.getuid(), 'Private path owner differs');
}
async function statOrNull(path) {
  try { return await lstat(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function readPrivate(path) {
  assert(isAbsolute(path), 'Private file path must be absolute');
  const entry = await lstat(path); privateStat(entry);
  const f = await open(path, F.O_RDONLY | (F.O_NOFOLLOW ?? 0));
  try {
    const st = await f.stat(); privateStat(st);
    assert(st.ino === entry.ino && st.dev === entry.dev, 'Private file changed');
    assert(st.size <= 8 * 1024 * 1024, 'Private file unexpectedly large');
    return await f.readFile('utf8');
  } finally { await f.close(); }
}
async function persistNew(name, value) {
  // Append-only records: partial/crashed intent remains a blocking marker.
  privateStat(await lstat(stateDir), true);
  const f = await open(join(stateDir, name), F.O_WRONLY | F.O_CREAT | F.O_EXCL | (F.O_NOFOLLOW ?? 0), 0o600);
  try { await f.writeFile(json(value) + '\n'); await f.sync(); }
  finally { await f.close(); }
  const d = await open(stateDir, F.O_RDONLY | (F.O_DIRECTORY ?? 0));
  try { await d.sync(); } finally { await d.close(); }
}
async function existingIntent() {
  const dir = await statOrNull(stateDir);
  if (!dir) return null;
  privateStat(dir, true);
  if (!await statOrNull(join(stateDir, 'intent.json'))) return null;
  // Presence alone blocks; dry mode never reads the private session seed.
  return { exists: true };
}
function assertOnboardingScope({ agent, method, miner, endpoint, model, escrow, duration, maxTurns, maxTokens }) {
  assert(cc.sameSessionAccount(agent, ONBOARDING.agent), 'First-grant exception is scoped to the Coinisan Agent');
  assert.equal(method, 'forceOpen', 'First-grant exception permits force-open only');
  assert(cc.sameSessionAccount(miner, ONBOARDING.miner), 'First-grant exception is scoped to no201');
  assert.equal(endpoint, ONBOARDING.endpoint); assert.equal(model, ONBOARDING.model);
  assert(escrow > 0n && escrow < ONBOARDING.maxEscrowExclusive, 'First-grant force escrow must be below 0.5 FLOP');
  assert.equal(duration, ONBOARDING.durationBlocks, 'First-grant force duration must be 1200 blocks');
  assert.equal(maxTurns, ONBOARDING.maxTurns, 'First-grant exception permits one turn');
  assert(Number.isSafeInteger(maxTokens) && maxTokens > 0 && maxTokens <= ONBOARDING.maxTokens,
    'First-grant exception permits at most 128 output tokens');
}
async function readiness() {
  const ro = await cc.createLongSessionRuntime({ api, miner: P.miner, endpoint: P.endpoint, turnTimeoutSeconds: 60 });
  const [signed] = await ro.requestOffer();
  assert(signed, 'No signed offer available to bind the miner session key');
  const o = signed.offer, block = await ro.finalizedBlock();
  assert(cc.sameSessionAccount(o.miner, P.miner));
  assert.equal(u8aToHex(o.modelHash), P.modelHash); assert.equal(o.precision, 2);
  assert(!o.forward && o.feeProfile === await ro.offerFeeProfile());
  // This offer binds the miner/enclave identity; it is not accepted as the force-session price.
  // The separate operator-authorized first-grant scope is checked against the actual force-open.
  assert(o.minEscrow >= 0n, 'Signed offer minimum must be nonnegative');
  assert(o.expiry > block + cc.CAPACITY_INCLUSION_MARGIN_BLOCKS);
  assert(cc.verify(decodeAddress(P.miner), cc.sessionOfferMessage(api.genesisHash.toU8a(), o), signed.minerSignature));
  assert.equal(await ro.offerNonceUsed(P.miner, o.nonce), false);
  const admission = await import(new URL('miner-admission.js', import.meta.resolve('@flop-labs/sdk')));
  const challenge = new Uint8Array(randomBytes(32));
  const proof = await admission.fetchSessionInfoProof(P.endpoint, challenge, fetch, 2);
  const m = proof.model_identity;
  const identity = { requestedSlug: m.requested_slug, registryModel: m.registry_model,
    registryVersion: m.registry_version, modelHash: bare32(m.model_hash), precision: m.precision,
    decodePolicyHash: bare32(m.decode_policy_hash), measuredRoot: bare32(m.measured_root), backendModelName: m.backend_model_name };
  assert.equal(identity.requestedSlug, P.model); assert.equal(identity.precision, 2);
  assert.equal(u8aToHex(identity.modelHash), P.modelHash); assert.equal(u8aToHex(identity.decodePolicyHash), P.policyHash);
  const build = cc.verifySessionInfoEvidence({ challenge: u8aToHex(challenge).slice(2), proof }, {
    genesisHash: api.genesisHash.toU8a(), account: decodeAddress(P.miner), enclaveKey: o.enclaveKey, modelIdentity: identity });
  assert(build, 'Signed ready proof invalid');
  await Promise.all([ro.assertModelIdentity(identity), ro.assertMinerAdmitted(P.miner)]);
  return { ro, identity, build, provedAt: Date.now(), evidence: { challenge: u8aToHex(challenge).slice(2), proof, signedOffer: signed } };
}
async function quoteGate(method, args, ready) {
  assert.equal(method, 'forceOpen');
  assert(Date.now() - ready.provedAt <= 60_000, 'Ready proof too old; no open permitted');
  const head = await api.rpc.chain.getFinalizedHead();
  const [at, header] = await Promise.all([api.at(head), api.rpc.chain.getHeader(head)]);
  assert.equal(at.runtimeVersion.specVersion.toNumber(), 1014042);
  assert(at.runtimeVersion.specVersion.eq(api.runtimeVersion.specVersion));
  await cc.assertFinalizedHeadFresh(api, head);
  const health = await api.rpc.system.health();
  assert(!health.isSyncing.isTrue && health.peers.toNumber() > 0, 'Observer is not ready');
  assert.equal(api.registry.chainDecimals[0], 18);
  const duration = (BigInt(P.seconds) * 1000n + BigInt(at.consts.babe.expectedBlockTime.toString()) - 1n) /
    BigInt(at.consts.babe.expectedBlockTime.toString());
  assert.equal(args[0], P.miner); assert(same(args[1], ready.identity.modelHash));
  assert(same(args[2], ready.identity.measuredRoot)); assert(same(args[3], ready.identity.decodePolicyHash));
  assert.equal(args[4], 2); assert.equal(BigInt(args[7]), P.escrow);
  assert.equal(BigInt(args[6].max_duration), duration); assert.equal(args[6].max_turns, 1); assert.equal(args[6].reattest_every, 1);
  assertOnboardingScope({ agent: opt.agent, method, miner: args[0], endpoint: P.endpoint, model: P.model,
    escrow: BigInt(args[7]), duration, maxTurns: args[6].max_turns, maxTokens: P.tokens });
  const [capacity, account] = await Promise.all([
    cc.readMinerCapacity(api, P.miner, head), at.query.system.account(opt.agent),
    ready.ro.assertMinerAdmitted(P.miner), ready.ro.assertModelIdentity(ready.identity),
  ]);
  assert(capacity?.fits, 'Miner has no free calibrated capacity');
  assert(duration <= BigInt(at.consts.computeChannel.maxUnconsentedSessionBlocks.toString()));
  const floor = capacity.rate * duration * BigInt(at.consts.computeChannel.unconsentedReservationTariff.toString());
  const call = api.tx.computeChannel[method](...args);
  const encoded = at.tx(call.toU8a()).signFake(opt.agent, {
    blockHash: head, genesisHash: api.genesisHash, nonce: account.nonce,
    era: at.registry.createType('ExtrinsicEra', { current: header.number, period: 64 }),
    runtimeVersion: api.runtimeVersion, signedExtensions: at.registry.signedExtensions,
  }).toU8a();
  const fee = BigInt((await at.call.transactionPaymentApi.queryInfo(encoded, encoded.length)).partialFee.toString());
  const ed = BigInt(at.consts.balances.existentialDeposit.toString());
  const frozenFree = max(0n, BigInt(account.data.frozen.toString()) - BigInt(account.data.reserved.toString()));
  const canDropProvider = account.consumers.isZero() || account.providers.gtn(1);
  const feeFloor = fee === 0n ? 0n : max(ed, frozenFree);
  const escrowFloor = canDropProvider ? frozenFree : max(ed, frozenFree);
  const required = fee + max(feeFloor, P.escrow + escrowFloor) + P.recoveryReserve;
  const free = BigInt(account.data.free.toString());
  const planned = P.escrow + fee + P.recoveryReserve;
  return { block: header.number.toString(), duration, floor, openingFee: fee, requiredFreeWithReserve: required,
    currentFree: free, quotedPlanIncludingReserve: planned, preflightCeiling: P.preflightCeiling,
    operatorException: { source: ONBOARDING.authorizationUrl, scope: 'one-off-first-grant-force' },
    standingOfferMinEscrow: ready.evidence.signedOffer.offer.minEscrow,
    eligible: floor <= P.escrow && planned <= P.preflightCeiling && free >= required,
    feeLimit: 'Preflight quote only; SDK recovery fees and inclusion-time fee drift are not hard-capped' };
}
// BEGIN ORIGINAL_FORCE_OPEN_RECOVERY
// One read-only reconciliation pass after one uncertain submission. It never
// submits, switches RPCs, replaces the intent, or treats channel presence as proof.
async function reconcileOriginalForceOpen(cause, originalOpen, channelIdV1) {
  assert(intentWritten && savedIntent && preparedSubmission, 'No durable original submission witness');
  assert.match(cause.txHash ?? '', /^0x[0-9a-f]{64}$/, 'Unknown original transaction hash');
  const intent = savedIntent, submission = preparedSubmission;
  assert.equal(intent.genesisHash, P.genesis);
  assert(cc.sameSessionAccount(intent.agent, opt.agent));
  assert(cc.sameSessionAccount(intent.miner, originalOpen.miner));
  assert.equal(intent.nonce, originalOpen.nonce.toString());
  for (const name of ['modelHash', 'measuredRoot', 'decodePolicyHash'])
    assert.equal(intent[name], u8aToHex(originalOpen[name]), 'Original intent identity differs');
  assert.equal(BigInt(intent.escrow), originalOpen.escrow);
  assert.equal(BigInt(intent.maxDuration), originalOpen.maxDuration);
  assert.equal(intent.precision, originalOpen.precision);
  const preparedId = channelIdV1(hexToU8a(P.genesis), decodeAddress(intent.agent),
    decodeAddress(intent.miner), originalOpen.nonce);
  assert.equal(u8aToHex(preparedId), intent.channelId, 'Original channel identifier differs');
  const [method, args] = cc.forceOpenCall(originalOpen);
  assert.equal(method, 'forceOpen');
  const expectedCall = api.tx.computeChannel[method](...args).method.toHex();
  assert.equal(expectedCall, submission.callHex, 'Original submitted call differs');
  const firstBlock = BigInt(submission.finalizedBlock) + 1n;
  const deadline = performance.now() + 60_000;
  const bounded = async operation => {
    const remaining = deadline - performance.now();
    assert(remaining > 0, 'Original-open reconciliation deadline exceeded');
    let timer;
    try {
      const result = await Promise.race([operation(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Original-open reconciliation deadline exceeded')), remaining);
      })]);
      assert(performance.now() < deadline, 'Original-open reconciliation deadline exceeded');
      return result;
    } finally { clearTimeout(timer); }
  };
  const hex = value => typeof value === 'string' ? value : value.toHex();
  const freshView = async () => {
    assert.equal(api.genesisHash.toHex(), P.genesis);
    const head = await bounded(() => api.rpc.chain.getFinalizedHead());
    const header = await bounded(() => api.rpc.chain.getHeader(head));
    const at = await bounded(() => api.at(head));
    assert.equal(at.runtimeVersion.specVersion.toNumber(), 1014042);
    assert.equal(at.runtimeVersion.transactionVersion.toNumber(), 2);
    await bounded(() => cc.assertFinalizedHeadFresh(api, head));
    return { head, at, block: BigInt(header.number.toString()) };
  };
  const initial = await freshView();
  assert(initial.block >= firstBlock, 'No later finalized block available');
  assert(initial.block - firstBlock < 256n, 'Original transaction exceeds bounded local scan');
  let found;
  // Block bodies first; historical state is queried only for the exact hash match.
  for (let height = firstBlock; height <= initial.block; height++) {
    const hash = await bounded(() => api.rpc.chain.getBlockHash(height));
    const signed = await bounded(() => api.rpc.chain.getBlock(hash));
    assert.equal(BigInt(signed.block.header.number.toString()), height);
    assert.equal(signed.block.header.hash.toHex(), hex(hash), 'Noncanonical block body');
    const matches = signed.block.extrinsics.map((tx, index) => ({ tx, index }))
      .filter(({ tx }) => tx.hash.toHex() === cause.txHash);
    assert(matches.length <= 1, 'Ambiguous original transaction');
    if (matches.length) { found = { ...matches[0], hash, height }; break; }
  }
  assert(found, 'Original transaction absent from bounded finalized history');
  const { tx, index, hash, height } = found;
  assert(tx.isSigned && cc.sameSessionAccount(tx.signer.toString(), intent.agent), 'Original payer differs');
  assert.equal(tx.method.section, 'computeChannel'); assert.equal(tx.method.method, 'forceOpen');
  assert.equal(tx.method.toHex(), submission.callHex, 'Finalized call differs from durable submission');
  const historical = await bounded(() => api.at(hash));
  assert.equal(historical.runtimeVersion.specVersion.toNumber(), 1014042);
  assert.equal(historical.runtimeVersion.transactionVersion.toNumber(), 2);
  const events = await bounded(() => historical.query.system.events());
  const phaseEvents = events.filter(row => row.phase.isApplyExtrinsic && row.phase.asApplyExtrinsic.toNumber() === index);
  assert.equal(phaseEvents.filter(({ event }) => event.section === 'system' && event.method === 'ExtrinsicSuccess').length, 1,
    'Exact original transaction has no finalized success');
  assert(!phaseEvents.some(({ event }) => event.section === 'system' && event.method === 'ExtrinsicFailed'),
    'Exact original transaction failed');
  const requested = phaseEvents.filter(({ event }) => event.section === 'computeChannel' && event.method === 'ForceOpenRequested');
  assert.equal(requested.length, 1, 'Exact original force-open event missing or ambiguous');
  const event = requested[0].event;
  const names = event.data.names?.length ? event.data.names : event.meta.fields.map(field =>
    field.name.isSome ? field.name.unwrap().toString() : '');
  assert.equal(names.length, event.data.length);
  const fields = new Map();
  names.forEach((name, i) => {
    const key = String(name).replace(/_/g, '').toLowerCase();
    assert(key && !fields.has(key), 'Ambiguous force-open event metadata'); fields.set(key, event.data[i]);
  });
  assert.equal(hex(fields.get('channelid')), intent.channelId, 'Finalized event names another channel');
  assert.equal(BigInt(fields.get('escrow').toString()), originalOpen.escrow);
  const ackDeadline = BigInt(fields.get('ackdeadline').toString());
  assert(ackDeadline > height, 'Invalid original acknowledgement deadline');
  const latest = await freshView();
  assert(latest.block >= height);
  assert.equal(hex(await bounded(() => api.rpc.chain.getBlockHash(height))), hex(hash), 'Original block is no longer canonical');
  const raw = await bounded(() => latest.at.query.computeChannel.channels(preparedId));
  assert(raw.isSome, 'Original finalized channel absent');
  const channel = raw.unwrap();
  assert(['PendingAck', 'Open'].includes(channel.state.type), 'Original channel is no longer resumable');
  assert(cc.sameSessionAccount(channel.agent.toString(), intent.agent), 'Finalized channel payer differs');
  assert(cc.sameSessionAccount(channel.miner.toString(), originalOpen.miner), 'Finalized channel miner differs');
  for (const name of ['agentKey', 'modelHash', 'measuredRoot'])
    assert.equal(hex(channel[name]), u8aToHex(originalOpen[name]), 'Finalized channel identity differs');
  const policy = await bounded(() => latest.at.query.computeChannel.channelDecodePolicies(preparedId));
  assert(policy.isSome && hex(policy.unwrap()) === intent.decodePolicyHash, 'Finalized channel policy differs');
  assert.equal(originalOpen.precision, 2); assert.equal(channel.precision.toString(), 'BF16');
  assert.equal(BigInt(channel.escrow.toString()), originalOpen.escrow);
  assert.equal(BigInt(channel.nonce.toString()), originalOpen.nonce);
  assert.equal(BigInt(channel.sla.maxTurns.toString()), BigInt(originalOpen.maxTurns));
  assert.equal(BigInt(channel.sla.maxDuration.toString()), originalOpen.maxDuration);
  assert.equal(BigInt(channel.sla.reattestEvery.toString()), BigInt(originalOpen.reattestEvery));
  const openedAt = BigInt(channel.openedAt.toString());
  assert(openedAt >= 0n && openedAt <= latest.block, 'Invalid finalized channel opening height');
  assert(channel.state.type === 'PendingAck' ? latest.block <= ackDeadline : latest.block <= openedAt + originalOpen.maxDuration,
    'Original channel deadline has expired');
  await bounded(() => persistNew('open-reconciled.json', {
    schema: 'coinisan.flop.single-turn.open-reconciled.v1', confirmedAt: new Date().toISOString(),
    genesisHash: P.genesis, channelId: intent.channelId, txHash: cause.txHash,
    blockHash: hex(hash), block: height.toString(), extrinsicIndex: index,
    callHex: submission.callHex, ackDeadline: ackDeadline.toString(),
    verifiedAtBlock: latest.block.toString(), state: channel.state.type,
  }));
  // A slow durable write must not turn an old finalized observation into a fresh proof.
  await bounded(() => cc.assertFinalizedHeadFresh(api, latest.head));
  return { channelId: preparedId, ackDeadline, escrow: originalOpen.escrow, txHash: cause.txHash };
}
function withOriginalForceOpenRecovery(runtime, TransactionUnconfirmedError, channelIdV1) {
  const original = runtime.chain.forceOpen.bind(runtime.chain);
  let called = false;
  runtime.chain.forceOpen = async open => {
    assert(!called, 'Only the original force-open submission is permitted'); called = true;
    assert(intentWritten, 'Original intent was not durably saved');
    try { return await original(open); }
    catch (cause) {
      if (!(cause instanceof TransactionUnconfirmedError)) throw cause;
      return reconcileOriginalForceOpen(cause, open, channelIdV1);
    }
  };
  return runtime;
}
// END ORIGINAL_FORCE_OPEN_RECOVERY

async function unlockExisting() {
  assert(opt.keystore && opt['password-file'], '--execute requires existing keystore and password-file paths');
  const encoded = await readPrivate(opt.keystore);
  let password = (await readPrivate(opt['password-file'])).replace(/\r?\n$/, '');
  try {
    const data = JSON.parse(encoded);
    assert.equal(data.encoding?.content?.[1], 'sr25519');
    const p = new Keyring({ type: 'sr25519', ss58Format: 42 }).addFromJson(data);
    p.decodePkcs8(password);
    assert(same(p.publicKey, decodeAddress(opt.agent)), 'Unlocked signer differs from configured Agent');
    const check = new TextEncoder().encode('Coinisan FLOP local wallet identity check v1');
    assert(p.verify(check, p.sign(check), decodeAddress(opt.agent)), 'Local signer verification failed');
    return p;
  } catch { throw new Error('Cannot unlock and verify the existing sr25519 Agent'); }
  finally { password = ''; }
}

try {
  assert(opt.agent && stateDir && isAbsolute(stateDir), '--agent and absolute --state-dir are required');
  decodeAddress(opt.agent);
  const old = await existingIntent();
  if (old) {
    say({ status: 'RECOVERY_REVIEW', newPurchase: false,
      channel: /^0x[0-9a-f]{64}$/.test(old.intent?.channelId ?? '') ? old.intent.channelId : null,
      reason: 'An intent exists. Inspect the original finalized channel and terminal events; this program will not reopen.' });
    process.exitCode = 3;
  } else {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.resolve('@flop-labs/sdk')), 'utf8'));
    assert.equal(pkg.version, '0.14.0', 'Draft audited only against SDK 0.14.0');
    await cc.ready();
    api = await connectFlopApi(P.rpc, undefined, { expectedGenesisHash: P.genesis, timeoutMs: 20_000 });
    assert.equal(api.runtimeVersion.specVersion.toNumber(), 1014042);
    assert.equal(api.runtimeVersion.transactionVersion.toNumber(), 2);
    const ready = await readiness();
    const ms = BigInt(api.consts.babe.expectedBlockTime.toString());
    const duration = (BigInt(P.seconds) * 1000n + ms - 1n) / ms;
    const dryCall = cc.forceOpenCall({ miner: P.miner, modelHash: ready.identity.modelHash,
      measuredRoot: ready.identity.measuredRoot, decodePolicyHash: ready.identity.decodePolicyHash,
      precision: 2, agentKey: decodeAddress(opt.agent), maxTurns: 1, maxDuration: duration,
      reattestEvery: 1, escrow: P.escrow, nonce: 0n });
    const initial = await quoteGate(...dryCall, ready);
    say({ status: opt.execute ? 'EXECUTION_PREFLIGHT' : 'DRY_RUN', execute: !!opt.execute,
      miner: P.miner, model: P.model, worker: ready.build.image, backend: ready.build.backend,
      escrow: P.escrow, tokens: P.tokens, seconds: P.seconds, ...initial });
    if (opt.execute && !initial.eligible) {
      say({ status: 'BLOCKED', newPurchase: false, reason: 'Funding/floor/budget gate did not pass' });
      process.exitCode = 2;
    } else if (opt.execute) {
      pair = await unlockExisting();
      await mkdir(stateDir, { recursive: true, mode: 0o700 }); privateStat(await lstat(stateDir), true);
      assert(!await existingIntent(), 'Intent appeared; refusing a second purchase');
      const chat = { version: 'flop.chat-turn.v2', model: P.model, max_tokens: P.tokens,
        messages: [{ role: 'user', content: 'A service accepted a paid request but disconnected before replying. Explain how its client should use a durable request ID, finalized state and a receipt to recover without buying the same work twice. Give three short practical steps.' }] };
      cc.validateChatTurnEnvelope(chat); cc.encodeChatTurnEnvelope(chat);
      const sessionOptions = { api, signer: pair, miner: P.miner, endpoint: P.endpoint,
        model: P.model, chat, maxTokens: P.tokens, maxDurationSeconds: P.seconds, maxFlop: P.escrow, via: 'force',
        beforeOpen: async (method, args) => {
          assert(!await existingIntent(), 'Existing intent blocks another open');
          const gate = await quoteGate(method, args, ready);
          assert(gate.eligible, 'Fresh funding/floor/budget gate failed');
          preparedSubmission = Object.freeze({ finalizedBlock: gate.block,
            callHex: api.tx.computeChannel[method](...args).method.toHex() });
        },
        onPrepared: async intent => {
          assert.equal(intent.version, 1); assert.equal(intent.genesisHash, P.genesis);
          assert(cc.sameSessionAccount(intent.agent, opt.agent)); assert.equal(intent.miner, P.miner);
          assert.equal(intent.modelHash, P.modelHash); assert.equal(intent.decodePolicyHash, P.policyHash);
          assert.equal(BigInt(intent.escrow), P.escrow); assert.equal(BigInt(intent.maxDuration), duration);
          savedIntent = intent;
          await persistNew('intent.json', { schema: 'coinisan.flop.single-turn.intent.v1',
            createdAt: new Date().toISOString(), intent, chat,
            readiness: cc.encodeJournalValue(ready.evidence), preflight: initial, submission: preparedSubmission,
            operatorException: initial.operatorException });
          intentWritten = true; // SDK awaits this callback BEFORE forceOpen submission.
        },
        onVerified: async (receipt, claim) => {
          assert(intentWritten, 'No durable intent');
          // Do not catch persistence failures: SDK must withhold its payment ACK.
          await persistNew('verified.json', { schema: 'coinisan.flop.single-turn.verified.v1',
            channelId: savedIntent.channelId, receipt: cc.encodeJournalValue(receipt), claim: cc.encodeJournalValue(claim) });
        },
      };
      const { createDirectSessionRuntime } = await import(new URL('compute-channel/direct-session-chain.js', import.meta.resolve('@flop-labs/sdk')));
      const { TransactionUnconfirmedError } = await import(new URL('watch-transaction.js', import.meta.resolve('@flop-labs/sdk')));
      const { channelIdV1 } = await import(new URL('compute-channel/transcript.js', import.meta.resolve('@flop-labs/sdk')));
      const runtime = withOriginalForceOpenRecovery(await createDirectSessionRuntime(sessionOptions), TransactionUnconfirmedError, channelIdV1);
      const result = await runDirectSession(sessionOptions, runtime);
      await persistNew('result.json', { schema: 'coinisan.flop.single-turn.result.v1',
        result: cc.encodeJournalValue(result) });
      say({ status: result.settlement.cooperative ? 'COOPERATIVE_RESULT_RECORDED' : 'FORCE_SETTLEMENT_POSTED_REQUIRES_FINALIZATION',
        channel: u8aToHex(result.channelId), settlementTx: result.settleTx, verifiedTurns: result.receipts.length,
        reply: result.reply, next: 'Independently verify finalized settlement and Agent voucher delta; do not rerun this purchase.' });
    }
  }
} catch (e) {
  say({ status: savedIntent ? 'RECOVERY_REVIEW' : 'BLOCKED', newPurchase: false,
    channel: savedIntent?.channelId ?? null,
    reason: e instanceof Error ? e.message : 'Unknown failure',
    diagnostics: getDirectSessionDiagnostics(e),
    next: savedIntent ? 'Keep all private records; reconcile the original channel. No replacement inference is authorized by this program.' : 'Resolve the preflight error; no automatic retry.' });
  process.exitCode = 2;
} finally {
  pair?.lock();
  if (api) await api.disconnect();
}
