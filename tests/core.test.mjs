import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GENESIS, ENDPOINTS, blankState, nextState, probe, checkAll, isHealthyResponse, formatAlert } from '../src/core.mjs';

const healthy = (timestamp, status='PASS') => ({ timestamp: new Date(timestamp).toISOString(), overall: status, services: ENDPOINTS.map(e=>({name:e.name,status:status==='PASS'?'PASS':'FAIL'})) });
const base = Date.parse('2026-11-17T10:00:00Z');
function runSequence(statuses, step=300_000) {
  let state=blankState(), events=[];
  for (let i=0;i<statuses.length;i++){ const result=nextState(state, healthy(base+i*step,statuses[i]));state=result.state;events.push(result.event); }
  return {state,events};
}

test('Faucet must report healthy indexer',()=> {
 assert.equal(isHealthyResponse('FAUCET',{status:'ok',connected:true,dependencies:{indexer:{ok:true}}}),true);
 assert.equal(isHealthyResponse('FAUCET',{status:'ok',connected:true,dependencies:{indexer:{ok:false}}}),false);
});
test('Gateway must match genesis and not be syncing',()=> {
 const b={status:'ok',connected:true,syncing:false,network:{network:'devnet',observed_genesis_hash:GENESIS}};
 assert.equal(isHealthyResponse('GATEWAY',b),true);
 assert.equal(isHealthyResponse('GATEWAY',{...b,syncing:true}),false);
 assert.equal(isHealthyResponse('GATEWAY',{...b,network:{...b.network,observed_genesis_hash:'wrong'}}),false);
});
test('Two failures trigger one outage',()=> {
 const {state,events}=runSequence(['DEGRADED','DEGRADED','DEGRADED']);
 assert.deepEqual(events,[null,'OUTAGE',null]);assert.equal(state.incidentId,1);assert.equal(state.status,'outage');
});
test('Two successes recover from outage',()=> {
 const {state,events}=runSequence(['DEGRADED','DEGRADED','PASS','PASS']);
 assert.deepEqual(events,[null,'OUTAGE',null,'RECOVERY']);assert.equal(state.status,'healthy');
});
test('Transient failure never triggers outage',()=> {
 const {state,events}=runSequence(['PASS','PASS','DEGRADED','PASS','PASS']);
 assert.equal(events.includes('OUTAGE'),false);assert.equal(state.status,'healthy');
});
test('Stale interval resets consecutive streak',()=> {
 let state=blankState(); ({state}=nextState(state,healthy(base,'DEGRADED')));
 const result=nextState(state,healthy(base+20*60*1000,'DEGRADED'));
 assert.equal(result.event,null); assert.equal(result.state.failures,1);
});
test('Out-of-order timestamp is refused',()=> {
 const {state}=nextState(blankState(),healthy(base,'PASS'));
 assert.throws(()=>nextState(state,healthy(base,'PASS')),/Non-monotonic/);
});
test('Recovery text is English and branded unofficial',()=> {
 const message=formatAlert('RECOVERY',healthy(base),3);
 assert.match(message,/RECOVERY/); assert.match(message,/Unofficial/);
});
test('HTTP failure is treated as failed check',async()=> {
 const fake=async()=>({status:503,text:async()=>JSON.stringify({status:'degraded',connected:true})});
 const x=await probe(ENDPOINTS[0],fake);assert.equal(x.status,'FAIL');assert.equal(x.error,'HTTP_503');
});
test('Network errors are sanitized',async()=> {
 const fake=async()=>{throw new Error('Sensitive URL and secret');};
 const x=await probe(ENDPOINTS[0],fake);
 assert.equal(x.error,'NETWORK_OR_RESPONSE_ERROR');assert.equal(JSON.stringify(x).includes('secret'),false);
});
test('Healthy end-to-end response supports three services',async()=> {
 const fake=async(url)=>({status:200,text:async()=>JSON.stringify(url.includes('faucet')?{status:'ok',connected:true,dependencies:{indexer:{ok:true}}}:url.includes('api.flop')?{status:'ok',connected:true,syncing:false,network:{network:'devnet',observed_genesis_hash:GENESIS}}:{status:'ok',connected:true,headLag:2})});
 const result=await checkAll(fake);assert.equal(result.overall,'PASS'); assert.equal(result.services.length,3);
});
