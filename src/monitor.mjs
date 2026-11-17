#!/usr/bin/env node
import { open, readFile, writeFile, mkdir, rename, stat, unlink, appendFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { homedir, platform, userInfo } from 'node:os';
import { join } from 'node:path';
import { blankState, checkAll, formatAlert, nextState } from './core.mjs';

const home = homedir();
const defaultApp = platform() === 'darwin'
  ? join(home, 'Library', 'Application Support', 'Coinisan-FLOP', 'monitor')
  : join(home, '.local', 'state', 'coinisan-flop-monitor');
const defaultLogs = platform() === 'darwin'
  ? join(home, 'Library', 'Logs', 'Coinisan-FLOP')
  : join(defaultApp, 'logs');
const appDir = process.env.FLOP_MONITOR_STATE_DIR || defaultApp;
const logDir = process.env.FLOP_MONITOR_LOG_DIR || defaultLogs;
const statePath = join(appDir, 'state.json');
const configPath = join(appDir, 'config.json');
const logPath = join(logDir, 'monitor.jsonl');
const lockPath = join(appDir, 'run.lock');
const mode = process.argv[2] ?? '--once';

const jsonRead = async (file, fallback) => {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
};
const persist = async (path, value) => {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await rename(tmp, path);
};

async function appendBoundedLog(obj) {
  const limit = 2 * 1024 * 1024;
  await mkdir(logDir, { recursive: true, mode: 0o700 });
  let size = 0;
  try { size = (await stat(logPath)).size; }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (size > limit) {
    // Only self-managed monitor logs are rotated. Keep at most ~6 MiB.
    try { await rename(`${logPath}.1`, `${logPath}.2`); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    await rename(logPath, `${logPath}.1`);
  }
  await appendFile(logPath, JSON.stringify(obj) + '\n', { mode: 0o600 });
}

async function sendTelegram(text, adminFile, keychainService) {
  const admin = await jsonRead(adminFile, null);
  if (!admin || !Number.isSafeInteger(admin.chatId) || !Number.isSafeInteger(admin.botId)) throw new Error('Invalid Telegram administrator configuration');
  const token = execFileSync('/usr/bin/security', [
    'find-generic-password', '-a', userInfo().username, '-s', keychainService, '-w'
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 }).trim();
  if (!token) throw new Error('Telegram token unavailable');
  const tg = async (method, payload) => {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(12000), redirect: 'error'
    });
    const body = await response.json();
    if (!response.ok || !body.ok) throw new Error(`Telegram ${method} failed (HTTP ${response.status})`);
    return body.result;
  };
  const bot = await tg('getMe', {});
  if (bot.id !== admin.botId) throw new Error('Telegram bot identity mismatch');
  return tg('sendMessage', { chat_id: admin.chatId, text, disable_web_page_preview: true });
}

async function acquire() {
  await mkdir(appDir, { recursive: true, mode: 0o700 });
  try { return await open(lockPath, 'wx', 0o600); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const s = await stat(lockPath).catch(() => null);
    if (s && Date.now() - s.mtimeMs > 180_000) {
      // Stale lock from this monitor's own directory; recover one time.
      await unlink(lockPath);
      return open(lockPath, 'wx', 0o600);
    }
    throw new Error('Monitor already running (lock held)');
  }
}

async function main() {
  if (!['--once', '--dry-run', '--status'].includes(mode)) throw new Error('Usage: --once | --dry-run | --status');
  if (mode === '--status') {
    const state = await jsonRead(statePath, blankState());
    console.log(JSON.stringify({ status: state.status, failures: state.failures, successes: state.successes, lastCheck: state.lastCheck, incidentId: state.incidentId }, null, 2));
    return;
  }
  if (mode === '--dry-run') {
    const check = await checkAll();
    const prior = await jsonRead(statePath, blankState());
    const decision = nextState(prior, check);
    console.log(JSON.stringify({ mode: 'DRY_RUN', ...check, proposedEvent: decision.event }, null, 2));
    return;
  }

  const lock = await acquire();
  try {
    const config = await jsonRead(configPath, { telegram: { enabled: false } });
    const check = await checkAll();
    const prior = await jsonRead(statePath, blankState());
    const { state, event } = nextState(prior, check);
    await persist(statePath, state);
    await appendBoundedLog({ ...check, incidentId: state.incidentId, state: state.status, transition: event });

    // Telegram is OFF unless explicitly enabled in a private config.
    if (config?.telegram?.enabled === true) {
      const adminFile = config.telegram.adminFile || join(home, '.flop-coinisan', 'telegram-admin.json');
      const service = config.telegram.keychainService || 'com.coinisan.flop.telegram.bot-token';
      let eventToSend = null;
      if (state.status === 'outage' && state.telegramSentIncidentId < state.incidentId) eventToSend = 'OUTAGE';
      if (state.status === 'healthy' && state.incidentId > 0 && state.telegramSentIncidentId === state.incidentId && state.telegramRecoveryIncidentId < state.incidentId) eventToSend = 'RECOVERY';
      if (eventToSend) {
        const msg = formatAlert(eventToSend, check, state.incidentId);
        try {
          await sendTelegram(msg, adminFile, service);
          if (eventToSend === 'OUTAGE') state.telegramSentIncidentId = state.incidentId;
          else state.telegramRecoveryIncidentId = state.incidentId;
          await persist(statePath, state);
          console.log('TELEGRAM_EVENT_SENT:', eventToSend);
        } catch (e) {
          console.error('TELEGRAM_DELIVERY_FAILED:', e?.message || 'unknown');
          process.exitCode = 2;
        }
      }
    }
    console.log('FLOP_MONITOR:', check.timestamp, check.overall, 'incident:', state.incidentId);
    for (const x of check.services) console.log(x.name, x.status, x.http ?? '-', x.latencyMs + 'ms');
    // DEGRADED is an observed network condition, not an application crash.
    if (check.overall !== 'PASS' && !process.exitCode) process.exitCode = 1;
  } finally {
    await lock.close();
    await unlink(lockPath).catch(() => {});
  }
}

main().catch(e => { console.error('MONITOR_ERROR:', e?.message || 'unknown'); process.exitCode = 3; });
