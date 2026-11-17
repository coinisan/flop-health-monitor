import { GENESIS } from '../src/core.mjs';
const mode = process.env.FLOP_TEST_STATUS ?? 'PASS';
globalThis.fetch = async (url) => {
  const isFaucet = String(url).includes('faucet');
  const isGateway = String(url).includes('api.flop');
  const data = mode === 'PASS'
    ? (isFaucet ? {status:'ok',connected:true,dependencies:{indexer:{ok:true}}} : isGateway ? {status:'ok',connected:true,syncing:false,network:{network:'devnet',observed_genesis_hash:GENESIS}} : {status:'ok',connected:true,headLag:0})
    : {status:'degraded',connected:false};
  return {status:mode === 'PASS'?200:503,text:async()=>JSON.stringify(data)};
};
