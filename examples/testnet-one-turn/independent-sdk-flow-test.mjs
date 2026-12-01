#!/usr/bin/env node
// Independent integration test: actual installed SDK flow + candidate decorator,
// with deterministic crypto, chain, transport and persistence doubles. No network,
// wallet, filesystem writes, real signatures, transactions or inference are used.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Usage: node independent-sdk-flow-test.mjs [wrapper] [SDK dist directory].
// Omitting the second path uses the locally installed @flop-labs/sdk package.
const candidatePath = process.argv[2] ?? fileURLToPath(new URL('./agent-one-turn.mjs', import.meta.url));
const sdkDir = process.argv[3] ?? dirname(fileURLToPath(import.meta.resolve('@flop-labs/sdk')));
const [candidate, sdk, watcher, chain] = await Promise.all([
  readFile(candidatePath, 'utf8'),
  readFile(join(sdkDir, 'compute-channel/direct-session.js'), 'utf8'),
  readFile(join(sdkDir, 'watch-transaction.js'), 'utf8'),
  readFile(join(sdkDir, 'compute-channel/chain.js'), 'utf8'),
]);
const helper = candidate.split('// BEGIN ORIGINAL_FORCE_OPEN_RECOVERY')[1]
  .split('// END ORIGINAL_FORCE_OPEN_RECOVERY')[0];
const executable = text => text.replace(/^import .*;\n/gm, '').replace(/\bexport /g, '');
const forceBuilder = chain.slice(chain.indexOf('export function forceOpenCall'), chain.indexOf('/**', chain.indexOf('export function forceOpenCall')));
const hex = a => '0x' + Buffer.from(a).toString('hex');
const bytes = s => Uint8Array.from(Buffer.from(s.slice(2), 'hex'));
const digest = (...parts) => Uint8Array.from(createHash('sha256').update(Buffer.concat(parts.map(x => Buffer.from(x)))).digest());
const account = s => digest(Buffer.from(s));
const num = n => ({ toString: () => String(n), toNumber: () => Number(n) });
const value = s => ({ toHex: () => s, toString: () => s });
const option = x => ({ isSome: x !== null, unwrap: () => x });
const encodeCall = args => hex(Buffer.from(JSON.stringify(args, (_k, x) => typeof x === 'bigint' ? String(x) : x instanceof Uint8Array ? hex(x) : x)));

async function scenario(name, settings = {}) {
  const stats = { submitted: 0, scanned: 0, info: 0, notifyOpen: 0, turns: 0, ack: 0, close: 0, writes: [] };
  const txHash = '0x' + '34'.repeat(32), blockHash = '0x' + '56'.repeat(32), headHash = '0x' + '78'.repeat(32);
  const genesis = '0x' + '12'.repeat(32), agent = 'agent', miner = 'miner';
  const modelHash = new Uint8Array(32).fill(3), measuredRoot = new Uint8Array(32).fill(4), decodePolicyHash = new Uint8Array(32).fill(5);
  const enclaveKey = new Uint8Array(32).fill(6);
  const identity = { modelHash, measuredRoot, decodePolicyHash, precision: 2, requestedSlug: 'model', registryModel: 'model', registryVersion: '1' };
  let originalOpen, expectedId, phaseEvents;
  const ctx = {
    assert, Uint8Array, BigInt, Buffer, TextEncoder, TextDecoder, Date, performance, setTimeout, clearTimeout,
    P: { genesis }, opt: { agent }, intentWritten: false, savedIntent: undefined, preparedSubmission: undefined,
    hexToU8a: bytes, u8aToHex: hex, decodeAddress: account,
    randomAsU8a: n => new Uint8Array(n).fill(n),
    SessionKey: { fromSeed: seed => ({ publicKey: seed }) }, ready: async () => {},
    u8aEq: (a, b) => hex(a) === hex(b), channelIdV1: (g, a, m, nonce) => digest(g, a, m, Buffer.from(String(nonce))),
    signOfferAcceptance: () => { throw Error('offer path forbidden'); }, offerOpenCall: () => { throw Error('offer path forbidden'); },
    encodeChatTurnEnvelope: () => {}, forceSettlePayable: () => 0n,
    renderDirectChat: () => ({ content: 'verified mock reply' }), decodeTextTurnOutput: () => Buffer.from('reply'),
    sanitizeDirectSessionDiagnostics: x => x,
    persistNew: async (file, data) => {
      if (settings.persistFails && file === 'open-reconciled.json') throw Error('fsync failure');
      stats.writes.push({ file, data });
    },
  };
  vm.createContext(ctx);
  Object.assign(ctx, vm.runInContext(executable(watcher) + '\n' + executable(forceBuilder)
    + '\n({ TransactionUnconfirmedError, FinalizedTransactionError });', ctx));
  ctx.cc = {
    sameSessionAccount: (a, b) => a === b,
    forceOpenCall: (...args) => ctx.forceOpenCall(...args),
    assertFinalizedHeadFresh: async () => {},
  };
  const event = (section, method, fields = {}) => {
    const data = Object.values(fields); data.names = Object.keys(fields);
    return { phase: { isApplyExtrinsic: true, asApplyExtrinsic: num(0) }, event: { section, method, data } };
  };
  const version = { specVersion: num(1014042), transactionVersion: num(2) };
  const channel = () => ({
    state: { type: 'Open' }, agent: { toString: () => agent }, miner: { toString: () => miner },
    agentKey: value(hex(originalOpen.agentKey)), modelHash: value(hex(modelHash)), measuredRoot: value(hex(measuredRoot)),
    precision: { toString: () => 'BF16' }, escrow: num(originalOpen.escrow), nonce: num(originalOpen.nonce),
    sla: { maxTurns: num(1), maxDuration: num(1200), reattestEvery: num(1) }, openedAt: num(101),
  });
  const at = { runtimeVersion: version, query: {
    system: { events: async () => phaseEvents },
    computeChannel: { channels: async () => option(channel()), channelDecodePolicies: async () => option(value(hex(decodePolicyHash))) },
  } };
  ctx.api = {
    genesisHash: value(genesis),
    tx: { computeChannel: { forceOpen: (...args) => ({ method: { toHex: () => encodeCall(args) } }) } },
    at: async () => at,
    rpc: { chain: {
      getFinalizedHead: async () => value(headHash),
      getHeader: async () => ({ number: num(101) }),
      getBlockHash: async () => value(blockHash),
      getBlock: async () => {
        stats.scanned++;
        return { block: { header: { number: num(101), hash: value(blockHash) }, extrinsics: [{
          isSigned: true, hash: value(txHash), signer: { toString: () => agent },
          method: { section: 'computeChannel', method: 'forceOpen', toHex: () => ctx.preparedSubmission.callHex },
        }] } };
      },
    } },
  };
  ctx.ChannelSession = {
    fromOpenChannel: () => ({
      aggregateGn: () => 1n, turnsVerified: () => stats.turns,
      forceSettlement: () => ({ publicClaim: true }),
      chatTurn: async (_request, verify, persist) => {
        stats.turns++;
        const receipt = { gN: 1n, output: Buffer.from('reply') };
        verify(receipt); await persist(receipt);
        assert(stats.writes.some(w => w.file === 'verified.json'), 'verified receipt must precede ACK');
        stats.ack++;
        return receipt;
      },
      closeCooperative: async callback => callback({ channelId: expectedId }),
      close: async () => { throw Error('unexpected force settlement'); },
    }),
  };
  vm.runInContext(executable(sdk) + '\n' + helper, ctx);
  const runtime = {
    genesisHash: bytes(genesis), agentAddress: agent, basePerTurn: 0n, maxDuration: 1200n,
    resolveIdentity: async () => identity, minerCalibrated: async () => true,
    chain: { forceOpen: async open => {
      stats.submitted++; originalOpen = open; expectedId = bytes(ctx.savedIntent.channelId);
      phaseEvents = [event('system', 'ExtrinsicSuccess'), event('computeChannel', 'ForceOpenRequested', {
        channel_id: value(settings.wrongChannel ? '0x' + '00'.repeat(32) : ctx.savedIntent.channelId),
        escrow: num(open.escrow), ack_deadline: num(1000),
      })];
      if (settings.finalizedFailure) throw new ctx.FinalizedTransactionError('Rejected', txHash, blockHash, agent, '0x' + '90'.repeat(32));
      throw new ctx.TransactionUnconfirmedError(txHash, 'Timeout');
    } },
    snapshot: async () => ({ block: 102n, channel: {
      state: 'Open', miner, agentKey: originalOpen.agentKey, enclaveKey, modelHash, measuredRoot, decodePolicyHash,
      precision: 2, escrow: 350n, openedAt: 101n, authoredOpenedAt: 101n, maxDuration: 1200n,
      snapshotCap: 10n, currentCap: 10n, pricePerGn: 1n,
    } }),
    pause: async () => { throw Error('unexpected polling'); },
    info: async () => { stats.info++; return { minerAddress: miner, enclaveKey, modelIdentity: identity, isReady: true, maxUnackedGn: 1n }; },
    transport: () => ({}),
    open: async () => { stats.notifyOpen++; },
    close: async () => { stats.close++; return { txHash, cooperative: true }; },
  };
  const options = {
    api: ctx.api, signer: {}, miner, model: 'model', chat: { model: 'model', max_tokens: 16 },
    maxFlop: 350n, maxTokens: 16, maxDurationSeconds: 1200, via: 'force',
    beforeOpen: async (method, args) => {
      assert.equal(method, 'forceOpen');
      ctx.preparedSubmission = { finalizedBlock: '100', callHex: encodeCall(args) };
    },
    onPrepared: async intent => {
      ctx.savedIntent = intent;
      await ctx.persistNew('intent.json', { intent, submission: ctx.preparedSubmission });
      ctx.intentWritten = true;
    },
    onVerified: async (receipt, claim) => ctx.persistNew('verified.json', { receipt, claim }),
  };
  const decorated = ctx.withOriginalForceOpenRecovery(runtime, ctx.TransactionUnconfirmedError, ctx.channelIdV1);
  let result, failure;
  try { result = await ctx.runDirectSession(options, decorated); } catch (error) { failure = error; }
  assert.equal(stats.submitted, 1);
  if (settings.finalizedFailure || settings.wrongChannel || settings.persistFails) {
    assert(failure, 'failure must stop actual SDK flow');
    assert.equal(stats.info + stats.notifyOpen + stats.turns + stats.ack + stats.close, 0);
    if (settings.finalizedFailure) assert.equal(stats.scanned, 0);
  } else {
    assert.ifError(failure);
    assert.equal(result.reply, 'verified mock reply');
    assert.deepEqual([stats.info, stats.notifyOpen, stats.turns, stats.ack, stats.close], [1, 1, 1, 1, 1]);
    assert.deepEqual(stats.writes.map(w => w.file), ['intent.json', 'open-reconciled.json', 'verified.json']);
    assert.equal(stats.writes[1].data.ackDeadline, '1000');
    assert(!JSON.stringify(stats.writes[1]).includes('sessionSeed'));
    await assert.rejects(() => decorated.chain.forceOpen(originalOpen), /Only the original force-open/);
    assert.equal(stats.submitted, 1);
  }
  console.log(`PASS ${name}`);
}

await scenario('actual SDK resumes original finalized request, persists before receipt ACK, one submission only');
await scenario('actual SDK stops on explicit finalized transaction failure', { finalizedFailure: true });
await scenario('actual SDK stops before HTTP/inference when finalized event names another channel', { wrongChannel: true });
await scenario('actual SDK stops before HTTP/inference when recovery evidence fsync fails', { persistFails: true });
console.log('4 independent actual-SDK flow tests passed; crypto, transport, chain and persistence are mocks');
