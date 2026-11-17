import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../src/monitor.mjs', import.meta.url));
const preloader = fileURLToPath(new URL('./mock-fetch.mjs', import.meta.url));
function createEnv() {
  const root=mkdtempSync(join(tmpdir(),'coinisan-flop-test-'));
  const state=join(root,'state'),logs=join(root,'logs');
  mkdirSync(state);mkdirSync(logs);
  writeFileSync(join(state,'config.json'),'{"telegram":{"enabled":false}}');
  return {root,state,logs};
}
function run(e, status, action='--once'){
  return spawnSync(process.execPath, ['--import',preloader,app,action],{
    encoding:'utf8',timeout:10000,
    env:{...process.env,FLOP_MONITOR_STATE_DIR:e.state,FLOP_MONITOR_LOG_DIR:e.logs,FLOP_TEST_STATUS:status}
  });
}

test('Monitored service logs, confirms incidents, recovers, and never sends disabled Telegram',()=>{
  const e=createEnv();
  for (const result of ['PASS','PASS','DEGRADED','DEGRADED','DEGRADED','PASS','PASS']){
    const p=run(e,result);
    assert.equal(p.status,result==='PASS'?0:1,p.stderr||p.stdout);
    assert.doesNotMatch(p.stdout,/TELEGRAM_EVENT_SENT/);
  }
  const state=JSON.parse(readFileSync(join(e.state,'state.json'),'utf8'));
  assert.equal(state.incidentId,1);
  assert.equal(state.status,'healthy');
  assert.equal(state.telegramSentIncidentId,0);
  assert.equal(readFileSync(join(e.logs,'monitor.jsonl'),'utf8').trim().split('\n').length,7);
  assert.equal(existsSync(join(e.state,'run.lock')),false);
});

test('Dry-run does not create a state or log',()=>{
  const e=createEnv();
  const p=run(e,'PASS','--dry-run');
  assert.equal(p.status,0,p.stderr);
  assert.match(p.stdout,/DRY_RUN/);
  assert.equal(existsSync(join(e.state,'state.json')),false);
  assert.equal(existsSync(join(e.logs,'monitor.jsonl')),false);
});

test('Existing lock prevents overlapping run without deleting any files',()=>{
  const e=createEnv();
  const lock=join(e.state,'run.lock');writeFileSync(lock,'owned');
  const p=run(e,'PASS');
  assert.equal(p.status,3);
  assert.match(p.stderr,/already running/);
  assert.equal(readFileSync(lock,'utf8'),'owned');
});

test('Log rotation bounds log growth',()=>{
  const e=createEnv();
  const log=join(e.logs,'monitor.jsonl');
  writeFileSync(log,'x'.repeat(2*1024*1024+1));
  const p=run(e,'PASS');assert.equal(p.status,0,p.stderr);
  assert.equal(existsSync(log+'.1'),true);
  assert.ok(statSync(log).size<10_000);
  assert.ok(statSync(log+'.1').size>2*1024*1024);
});
