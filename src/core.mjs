// No network connections, filesystem access or secrets in this module.
export const GENESIS = '0x99c172c095340ace980631f9123544c6bebd4839f3437e463533422d8be2d631';

export const ENDPOINTS = Object.freeze([
  { name: 'FAUCET', url: 'https://faucet.flop.network/health' },
  { name: 'EXPLORER', url: 'https://explorer.devnet.flop.network/api/health' },
  { name: 'GATEWAY', url: 'https://api.flop.network/health' }
]);

const validStatus = (x) => x?.status === 'ok' && x.connected === true;
export function isHealthyResponse(name, body) {
  if (!validStatus(body)) return false;
  if (name === 'FAUCET') return body.dependencies?.indexer?.ok === true;
  if (name === 'GATEWAY') return body.syncing === false && body.network?.network === 'devnet' && body.network?.observed_genesis_hash === GENESIS;
  if (name === 'EXPLORER') return true;
  return false;
}

export async function probe({ name, url }, fetcher = fetch, timeoutMs = 15000) {
  const start = Date.now();
  try {
    const res = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' }, redirect: 'error' });
    // Limit untrusted response bytes; avoid large/malicious bodies.
    const text = await res.text();
    if (text.length > 100_000) throw new Error('response_too_large');
    const body = JSON.parse(text);
    return {
      name,
      http: res.status,
      status: res.status === 200 && isHealthyResponse(name, body) ? 'PASS' : 'FAIL',
      latencyMs: Date.now() - start,
      headLag: Number.isFinite(body.headLag) ? body.headLag : null,
      error: res.status === 200 ? null : `HTTP_${res.status}`
    };
  } catch (error) {
    const code = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_OR_RESPONSE_ERROR';
    return { name, http: null, status: 'FAIL', latencyMs: Date.now() - start, headLag: null, error: code };
  }
}

export async function checkAll(fetcher = fetch, timeoutMs = 15000) {
  const services = await Promise.all(ENDPOINTS.map(ep => probe(ep, fetcher, timeoutMs)));
  return { timestamp: new Date().toISOString(), overall: services.every(s => s.status === 'PASS') ? 'PASS' : 'DEGRADED', services };
}

export function blankState() {
  return { version: 1, status: 'unknown', failures: 0, successes: 0, lastCheck: null, incidentId: 0, telegramSentIncidentId: 0, telegramRecoveryIncidentId: 0 };
}

/** The state machine is deterministic and side-effect free. */
export function nextState(prior, check, { confirmationCount = 2, maxGapMs = 12 * 60 * 1000 } = {}) {
  if (!prior || prior.version !== 1) throw new Error('Invalid state');
  if (!['PASS', 'DEGRADED'].includes(check?.overall)) throw new Error('Invalid health check');
  const now = Date.parse(check.timestamp);
  if (!Number.isFinite(now)) throw new Error('Invalid timestamp');
  const prev = prior.lastCheck == null ? NaN : Date.parse(prior.lastCheck);
  if (Number.isFinite(prev) && now <= prev) throw new Error('Non-monotonic timestamp');
  const expired = Number.isFinite(prev) && now - prev > maxGapMs;
  const state = { ...prior, lastCheck: check.timestamp, failures: expired ? 0 : prior.failures, successes: expired ? 0 : prior.successes };
  let event = null;
  if (check.overall === 'DEGRADED') {
    state.failures += 1; state.successes = 0;
    if (state.failures >= confirmationCount && state.status !== 'outage') {
      state.incidentId += 1;
      state.status = 'outage';
      event = 'OUTAGE';
    }
  } else {
    state.successes += 1; state.failures = 0;
    if (state.successes >= confirmationCount && state.status !== 'healthy') {
      if (state.status === 'outage') event = 'RECOVERY';
      state.status = 'healthy';
    }
  }
  return { state, event };
}

export function formatAlert(event, check, incidentId) {
  if (!['OUTAGE', 'RECOVERY'].includes(event)) throw new Error('Unsupported event');
  const failed = check.services.filter(s => s.status !== 'PASS').map(s => s.name);
  const statusText = event === 'OUTAGE'
    ? `OUTAGE: Two consecutive checks failed.\nAffected: ${failed.join(', ') || 'Unknown'}`
    : 'RECOVERY: All monitored endpoints passed two consecutive checks.';
  return `FLOP Alerts | Devnet\n\n${statusText}\nUTC: ${check.timestamp}\nIncident: ${incidentId}\n\nUnofficial community monitor. Not a FLOP Labs status announcement.`;
}
