// Offline behavioral tests for the exact inline helper shipped in agent-one-turn.mjs.
// Usage: node original-open-recovery.test.mjs [path/to/agent-one-turn.mjs]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const sourcePath = process.argv[2] ?? fileURLToPath(new URL('./agent-one-turn.mjs', import.meta.url));
const source = readFileSync(sourcePath, 'utf8');
const begin = source.indexOf('// BEGIN ORIGINAL_FORCE_OPEN_RECOVERY');
const end = source.indexOf('// END ORIGINAL_FORCE_OPEN_RECOVERY', begin);
assert(begin >= 0 && end > begin, 'Exact shipped recovery helper must be present');
const helper = source.slice(begin, end);
const hash = digit => '0x' + digit.repeat(64);
const codecNumber = value => ({ toString: () => String(value), toNumber: () => Number(value) });
const unhex = value => new Uint8Array(Buffer.from(value.slice(2), 'hex'));
const hex = value => '0x' + Buffer.from(value).toString('hex');
const codecHash = value => ({ toHex: () => value, toU8a: () => unhex(value) });
const some = value => ({ isSome: true, unwrap: () => value });
const none = () => ({ isSome: false, unwrap: () => { throw new Error('None'); } });
const genesis = hash('a'), channelId = hash('b'), txHash = hash('c');
const otherHash = hash('d'), modelHash = hash('e'), measuredRoot = hash('f');
const policyHash = hash('1'), agentKey = hash('2');
const blockHash = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const encodeCall = args => '0x' + Buffer.from(JSON.stringify(args, (_, value) => {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return hex(value);
  return value;
})).toString('hex');
const forceOpenCall = open => ['forceOpen', [open.miner, open.modelHash, open.measuredRoot,
  open.decodePolicyHash, open.precision, open.agentKey,
  { max_turns: open.maxTurns, max_duration: open.maxDuration, reattest_every: open.reattestEvery },
  open.escrow, open.nonce]];
class TransactionUnconfirmedError extends Error {
  constructor(tx = txHash) { super('fixture uncertain watch'); this.txHash = tx; }
}
class FinalizedTransactionError extends Error {}
const eventRow = (section, method, index, data = []) => ({
  phase: { isApplyExtrinsic: true, asApplyExtrinsic: codecNumber(index) },
  event: { section, method, data },
});

function fixture() {
  const open = { miner: 'miner-A', modelHash: unhex(modelHash), measuredRoot: unhex(measuredRoot),
    decodePolicyHash: unhex(policyHash), precision: 2, agentKey: unhex(agentKey),
    escrow: 350n, maxTurns: 1, maxDuration: 1200n, reattestEvery: 1, nonce: 77n };
  const callHex = encodeCall(forceOpenCall(open)[1]);
  const intent = { genesisHash: genesis, agent: 'agent-A', miner: open.miner,
    nonce: '77', modelHash, measuredRoot, decodePolicyHash: policyHash, precision: 2,
    escrow: '350', maxDuration: '1200', channelId, sessionSeed: 'PRIVATE_FIXTURE_NOT_FOR_LOGGING' };
  const data = [codecHash(channelId), codecNumber(350), codecNumber(777)];
  data.names = ['channel_id', 'escrow', 'ack_deadline'];
  const requested = eventRow('computeChannel', 'ForceOpenRequested', 1, data);
  const channel = { agent: codecNumber('agent-A'), miner: codecNumber('miner-A'),
    agentKey: codecHash(agentKey), modelHash: codecHash(modelHash), measuredRoot: codecHash(measuredRoot),
    precision: codecNumber('BF16'), escrow: codecNumber(350), nonce: codecNumber(77),
    sla: { maxTurns: codecNumber(1), maxDuration: codecNumber(1200), reattestEvery: codecNumber(1) },
    // The runtime anchor can precede the inclusion block; do not assume equality.
    openedAt: codecNumber(98), state: { type: 'Open' } };
  const f = { open, intent, submission: { finalizedBlock: '100', callHex }, channel,
    currentHeight: 104n, txHeight: 102n, txIndex: 1, requested,
    events: [eventRow('system', 'ExtrinsicSuccess', 1), requested],
    specVersion: 1014042, transactionVersion: 2, historicalRuntime: 1014042,
    originalError: new TransactionUnconfirmedError(), originalResult: null,
    bodyHashMismatch: false, canonicalFlip: false, absent: false, rawMissing: false,
    policyMissing: false, pruned: false, expireReadBudget: false,
    persistError: null, staleAfterPersist: false, stale: false, persistDelay: 0,
    monotonic: 0, freshnessCalls: 0, viewCalls: 0, blockReads: 0, stateReads: 0,
    forceCalls: 0, records: [], trace: [], intentWritten: true };
  f.tx = { isSigned: true, signer: codecNumber('agent-A'), hash: codecHash(txHash),
    method: { section: 'computeChannel', method: 'forceOpen', toHex: () => callHex } };
  const at = historical => ({
    runtimeVersion: { specVersion: codecNumber(historical ? f.historicalRuntime : f.specVersion),
      transactionVersion: codecNumber(f.transactionVersion) },
    query: {
      system: { events: async () => { f.stateReads++; if (f.pruned) throw new Error('state already discarded'); return f.events; } },
      computeChannel: {
        channels: async () => { f.trace.push('channel'); return f.rawMissing ? none() : some(f.channel); },
        channelDecodePolicies: async () => { f.trace.push('policy'); return f.policyMissing ? none() : some(codecHash(f.policyHash ?? policyHash)); },
      },
    },
  });
  f.api = {
    genesisHash: { toHex: () => f.genesis ?? genesis },
    tx: { computeChannel: { forceOpen: (...args) => ({ method: { toHex: () => encodeCall(args) } }) } },
    rpc: { chain: {
      getFinalizedHead: async () => { f.viewCalls++; f.trace.push('head'); return codecHash(blockHash(f.currentHeight)); },
      getHeader: async () => ({ number: codecNumber(f.currentHeight) }),
      getBlockHash: async height => {
        f.trace.push('blockHash');
        return codecHash(f.canonicalFlip && f.viewCalls > 1 ? otherHash : blockHash(height));
      },
      getBlock: async hashCodec => {
        f.blockReads++; f.trace.push('block');
        if (f.expireReadBudget) f.monotonic = 60_001;
        const height = BigInt(hashCodec.toHex());
        return { block: { header: { number: codecNumber(height),
          hash: codecHash(f.bodyHashMismatch ? otherHash : blockHash(height)) },
          extrinsics: !f.absent && height === f.txHeight ? [
            { hash: codecHash(otherHash) }, f.tx,
          ] : [] } };
      },
    } },
    at: async hashCodec => at(BigInt(hashCodec.toHex()) === f.txHeight),
  };
  const context = vm.createContext({
    assert, setTimeout, clearTimeout, performance: { now: () => f.monotonic }, Date,
    api: f.api, P: { genesis }, opt: { agent: 'agent-A' },
    get intentWritten() { return f.intentWritten; },
    savedIntent: f.intent, preparedSubmission: f.submission,
    hexToU8a: unhex, u8aToHex: hex,
    decodeAddress: address => Buffer.from(address),
    cc: { sameSessionAccount: (a, b) => a === b, forceOpenCall,
      assertFinalizedHeadFresh: async (_api, head) => {
        f.freshnessCalls++; f.trace.push('fresh:' + head.toHex());
        if (f.stale || (f.staleAfterPersist && f.records.length)) throw new Error('stale finalized head');
      } },
    persistNew: async (name, record) => {
      f.trace.push('persist'); f.monotonic += f.persistDelay;
      if (f.persistError) throw f.persistError;
      f.records.push({ name, record });
    },
  });
  f.helper = vm.runInContext(helper + '\n({ reconcileOriginalForceOpen, withOriginalForceOpenRecovery });', context);
  f.runtime = { chain: { forceOpen: async original => {
    assert.equal(original, f.open); f.forceCalls++; f.trace.push('submit');
    if (f.originalError) throw f.originalError;
    return f.originalResult;
  } }, untouched: Symbol('stock-runtime') };
  f.decorate = () => f.helper.withOriginalForceOpenRecovery(f.runtime, TransactionUnconfirmedError,
    (_genesis, agent, miner, nonce) => {
      assert.equal(agent.toString(), 'agent-A'); assert.equal(miner.toString(), 'miner-A');
      assert.equal(nonce, 77n); return unhex(f.derivedChannelId ?? channelId);
    });
  return f;
}

const results = [];
async function test(name, run) { await run(); results.push(name); }
async function rejectsFixture(mutate, pattern) {
  const f = fixture(); mutate(f); f.decorate();
  await assert.rejects(f.runtime.chain.forceOpen(f.open), pattern);
  assert.equal(f.forceCalls, 1, 'Only one original submission');
  assert.equal(f.records.length, 0, 'No success record for rejected proof');
  return f;
}
await test('exact original finalized transaction resumes the same SDK runtime once', async () => {
  const f = fixture(), untouched = f.runtime.untouched;
  const rt = f.decorate();
  assert.equal(rt, f.runtime); assert.equal(rt.untouched, untouched);
  const result = await rt.chain.forceOpen(f.open);
  assert.equal(f.forceCalls, 1); assert.equal(hex(result.channelId), channelId);
  assert.equal(result.txHash, txHash); assert.equal(result.ackDeadline, 777n);
  assert.equal(result.escrow, 350n); assert.equal(f.records.length, 1);
  assert.equal(f.records[0].name, 'open-reconciled.json');
  assert.equal(f.records[0].record.block, '102'); assert.equal(f.records[0].record.extrinsicIndex, 1);
  assert(!JSON.stringify(f.records).includes('PRIVATE_FIXTURE'));
  assert(f.trace.lastIndexOf('persist') < f.trace.length - 1);
  assert(f.trace.at(-1).startsWith('fresh:'));
  await assert.rejects(rt.chain.forceOpen(f.open), /Only the original/);
  assert.equal(f.forceCalls, 1);
});
await test('normal SDK success returns unchanged with no history lookup', async () => {
  const f = fixture(); f.originalError = null; f.originalResult = { stock: true }; f.decorate();
  assert.equal(await f.runtime.chain.forceOpen(f.open), f.originalResult);
  assert.equal(f.forceCalls, 1); assert.equal(f.viewCalls, 0); assert.equal(f.records.length, 0);
});
for (const error of [new FinalizedTransactionError('known finalized failure'), new Error('ordinary failure'),
  Object.assign(new Error('duck-typed error'), { code: 'TRANSACTION_UNCONFIRMED', txHash })]) {
  await test('only real TransactionUnconfirmedError is eligible: ' + error.message, async () => {
    const f = fixture(); f.originalError = error; f.decorate();
    await assert.rejects(f.runtime.chain.forceOpen(f.open), e => e === error);
    assert.equal(f.forceCalls, 1); assert.equal(f.viewCalls, 0); assert.equal(f.records.length, 0);
  });
}
await test('missing durable intent blocks even the original submission', async () => {
  const f = fixture(); f.intentWritten = false; f.decorate();
  await assert.rejects(f.runtime.chain.forceOpen(f.open), /durably saved/);
  assert.equal(f.forceCalls, 0); assert.equal(f.viewCalls, 0);
});
const rejections = [
  ['missing transaction hash', f => { f.originalError.txHash = undefined; }],
  ['mismatched intent nonce', f => { f.intent.nonce = '78'; }],
  ['mismatched derived channel', f => { f.derivedChannelId = otherHash; }],
  ['changed recorded call', f => { f.submission.callHex = '0x00'; }],
  ['wrong genesis', f => { f.genesis = otherHash; }],
  ['wrong current runtime', f => { f.specVersion = 1014041; }],
  ['wrong historical runtime', f => { f.historicalRuntime = 1014041; }],
  ['wrong transaction version', f => { f.transactionVersion = 3; }],
  ['unfinalized original transaction', f => { f.txHeight = 105n; }],
  ['transaction absent from bounded history', f => { f.absent = true; }],
  ['mismatched block body', f => { f.bodyHashMismatch = true; }],
  ['unsigned transaction', f => { f.tx.isSigned = false; }],
  ['different payer', f => { f.tx.signer = codecNumber('agent-B'); }],
  ['different finalized call bytes', f => { f.tx.method.toHex = () => '0x12'; }],
  ['different finalized pallet', f => { f.tx.method.section = 'utility'; }],
  ['different finalized call method', f => { f.tx.method.method = 'openChannel'; }],
  ['success event from another extrinsic', f => { f.events[0].phase.asApplyExtrinsic = codecNumber(2); }],
  ['force-open event from another extrinsic', f => { f.requested.phase.asApplyExtrinsic = codecNumber(2); }],
  ['finalized extrinsic failure', f => { f.events.push(eventRow('system', 'ExtrinsicFailed', 1)); }],
  ['duplicate success event', f => { f.events.push(eventRow('system', 'ExtrinsicSuccess', 1)); }],
  ['duplicate force-open event', f => { f.events.push(f.requested); }],
  ['event for another channel', f => { f.requested.event.data[0] = codecHash(otherHash); }],
  ['event escrow mismatch', f => { f.requested.event.data[1] = codecNumber(351); }],
  ['impossible event deadline', f => { f.requested.event.data[2] = codecNumber(100); }],
  ['ambiguous metadata names', f => { f.requested.event.data.names[1] = 'channel_id'; }],
  ['pruned event state', f => { f.pruned = true; }],
  ['candidate hash no longer canonical', f => { f.canonicalFlip = true; }],
  ['missing finalized channel', f => { f.rawMissing = true; }],
  ['closed channel', f => { f.channel.state.type = 'Closed'; }],
  ['different channel payer', f => { f.channel.agent = codecNumber('agent-B'); }],
  ['different channel miner', f => { f.channel.miner = codecNumber('miner-B'); }],
  ['different session key', f => { f.channel.agentKey = codecHash(otherHash); }],
  ['different model', f => { f.channel.modelHash = codecHash(otherHash); }],
  ['different measured root', f => { f.channel.measuredRoot = codecHash(otherHash); }],
  ['missing policy', f => { f.policyMissing = true; }],
  ['different policy', f => { f.policyHash = otherHash; }],
  ['different precision', f => { f.channel.precision = codecNumber('FP16'); }],
  ['different escrow', f => { f.channel.escrow = codecNumber(351); }],
  ['different channel nonce', f => { f.channel.nonce = codecNumber(78); }],
  ['different maximum turns', f => { f.channel.sla.maxTurns = codecNumber(2); }],
  ['different duration', f => { f.channel.sla.maxDuration = codecNumber(1199); }],
  ['different reattestation interval', f => { f.channel.sla.reattestEvery = codecNumber(2); }],
  ['future opening anchor', f => { f.channel.openedAt = codecNumber(105); }],
  ['expired PendingAck', f => { f.channel.state.type = 'PendingAck'; f.currentHeight = 778n; f.submission.finalizedBlock = '700'; f.txHeight = 702n; }],
  ['expired Open', f => { f.channel.openedAt = codecNumber(0); f.currentHeight = 1201n; f.submission.finalizedBlock = '1100'; f.txHeight = 1102n; f.requested.event.data[2] = codecNumber(1777); }],
  ['stale finalized head', f => { f.stale = true; }],
  ['history range exceeds 256 blocks', f => { f.currentHeight = 357n; }],
  ['monotonic read budget exhausted', f => { f.expireReadBudget = true; }],
  ['durable recovery write failure', f => { f.persistError = new Error('directory fsync failed'); }],
];
for (const [name, mutate] of rejections) await test(name + ' refuses continuation', () => rejectsFixture(mutate));
await test('metadata-field fallback keeps named event binding', async () => {
  const f = fixture(); delete f.requested.event.data.names;
  f.requested.event.meta = { fields: ['channel_id', 'escrow', 'ack_deadline'].map(name => ({ name: some(codecNumber(name)) })) };
  f.decorate(); assert.equal((await f.runtime.chain.forceOpen(f.open)).ackDeadline, 777n);
});
await test('PendingAck before its real event deadline can resume the original SDK wait', async () => {
  const f = fixture(); f.channel.state.type = 'PendingAck'; f.decorate();
  assert.equal((await f.runtime.chain.forceOpen(f.open)).ackDeadline, 777n);
});
await test('a head that becomes stale during persistence never resumes', async () => {
  const f = fixture(); f.staleAfterPersist = true; f.decorate();
  await assert.rejects(f.runtime.chain.forceOpen(f.open), /stale finalized head/);
  assert.equal(f.records.length, 1); assert.equal(f.forceCalls, 1);
});
await test('persistence exceeding the shared time budget never resumes', async () => {
  const f = fixture(); f.persistDelay = 60_001; f.decorate();
  await assert.rejects(f.runtime.chain.forceOpen(f.open), /deadline exceeded/);
  assert.equal(f.records.length, 1); assert.equal(f.forceCalls, 1);
});
await test('prepared durable witness is captured after the fresh gate and before submission', async () => {
  const beforeOpen = source.indexOf('beforeOpen: async (method, args)');
  const capture = source.indexOf('preparedSubmission = Object.freeze', beforeOpen);
  const prepared = source.indexOf('onPrepared: async intent', capture);
  const write = source.indexOf("await persistNew('intent.json'", prepared);
  const success = source.indexOf('intentWritten = true', write);
  assert(beforeOpen >= 0 && capture > beforeOpen && prepared > capture && write > prepared && success > write);
  assert(source.slice(write, success).includes('submission: preparedSubmission'));
  assert(source.includes('const result = await runDirectSession(sessionOptions, runtime);'));
  assert(source.includes("await persistNew('verified.json'"));
});
console.log(JSON.stringify({ status: 'PASS', cases: results.length, offline: true,
  realWalletsRead: false, realNetworkRequests: 0, source: sourcePath, results }, null, 2));
