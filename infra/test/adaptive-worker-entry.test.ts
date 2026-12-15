import {test} from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveWorkerAddressFromEnvironment,adaptiveWorkerMain} from '../lib/adaptive-worker-entry.js';
test('entry consumes only four task bindings, not caller credentials',()=>{
 const env={ADAPTIVE_RHO_ADAPTIVE_GATEWAY_URL:'url',ADAPTIVE_RHO_ADAPTIVE_CAMPAIGN:'c',ADAPTIVE_RHO_ADAPTIVE_ATTEMPT:'t',ADAPTIVE_RHO_ADAPTIVE_DISPATCH_HASH:'h',AWS_SECRET_ACCESS_KEY:'not-read'};
 assert.deepEqual(adaptiveWorkerAddressFromEnvironment(env),{url:'url',campaign:'c',token:'t',dispatchHash:'h'});
 for(const key of Object.keys(env).filter(k=>k.startsWith('ADAPTIVE_')))assert.throws(()=>adaptiveWorkerAddressFromEnvironment({...env,[key]:''}));
});
test('entry cannot run on missing or unreviewed arguments',async()=>{
 for(const args of [[],['--run'],['--adaptive-worker','extra']])await assert.rejects(()=>adaptiveWorkerMain(args,new AbortController().signal),/invalid adaptive worker command/);
});
