import {publishScientificResultV2} from '../lib/scientific-result-publisher-v2.js';
import test from 'node:test';import assert from 'node:assert/strict';import {pilotExecutionCandidateFiles} from '../lib/pilot-execution-candidate.js';
const member=(shard:number)=>({shard,attempt:`a${shard}`,taskArn:`t${shard}`,inputDigest:'i',claimDigest:'c',reportDigest:'r',envelope:{envelopeHash:`e${shard}`},files:new Map([
 ['primary/series-plan.json',Buffer.from('[{"unit_id":"primary"}]')],['ablations/series-plan.json',Buffer.from('[{"unit_id":"ablation"}]')],
 [`shards/pilot-shard-${shard}-results.json`,Buffer.from(JSON.stringify(Array.from({length:44},(_,i)=>({unit_id:`u${shard}-${i}`}))))]])});
test('pilot aggregate deduplicates preparation and preserves both result inventories',()=>{const collected:any={members:[member(1),member(0)],profileHash:'sha256:'+'a'.repeat(64)};const files=pilotExecutionCandidateFiles('v2-pilot','sha256:'+'b'.repeat(64),collected);assert(files.some(f=>f.path==='execution-attempts.json'));assert(files.some(f=>f.path==='prepared/primary/series-plan.json'));assert.equal(files.filter(f=>f.path.startsWith('results/')).length,2);assert.equal(JSON.parse(files.find(f=>f.path==='manifest.json')!.bytes.toString()).units,88);});
test('pilot aggregate refuses duplicate units',()=>{const a:any=member(0),b:any=member(1);b.files.set('shards/pilot-shard-1-results.json',a.files.get('shards/pilot-shard-0-results.json'));assert.throws(()=>pilotExecutionCandidateFiles('v2-pilot','sha256:'+'b'.repeat(64),{members:[a,b],profileHash:'sha256:'+'a'.repeat(64)} as any));});


test('pilot execution publishes the 88-unit aggregate with a four-object batch ceiling',async()=>{
 const campaign='v2-pilot-fixture',configurationHash='sha256:'+'b'.repeat(64),image='sha256:'+'a'.repeat(64);
 const dependencies=['generation','evaluation','training','selection'].map(stage=>({stage,experiment_id:campaign,configuration_hash:configurationHash,
  key:'jobs/v2/'+stage+'/'+campaign+'/'+configurationHash.slice(7)+'/manifest.json',version_id:'prior',sha256:image}));
 const body=JSON.stringify({schema_version:'2.0.0',task_class:'execution',experiment_id:campaign,configuration_hash:configurationHash,
  dependencies,task_token:'fixture-only'});
 const files=pilotExecutionCandidateFiles(campaign,configurationHash,{members:[member(1),member(0)],profileHash:image} as any);
 const uniqueObjects=new Set(files.map(f=>f.sha256)).size;
 for(const reject of [false,true]){
  const versions=new Map<string,Uint8Array>(),readbacks=new Set<string>();
  let active=0,peak=0,writes=0,early=false;
  const ref=publishScientificResultV2(body,'execution',image,files,{
   guard:async()=>{},
   async putIfAbsent(key,bytes){
    assert(!versions.has(key),'write repeated');
    if(key.endsWith('/manifest.json'))early=readbacks.size!==uniqueObjects;
    const index=writes++;
    versions.set(key,bytes);
    active++;peak=Math.max(peak,active);
    try{
     await new Promise(resolve=>setImmediate(resolve));
     if(reject&&index===0)throw Error('uncertain object response');
     return 'v1';
    }finally{active--;}
   },
   async read(key,version){assert.equal(version,'v1');readbacks.add(key);return versions.get(key)!;}
  },new AbortController().signal,'pilot-execution-aggregate');
  if(reject){
   await assert.rejects(ref,/uncertain object response/);
   assert.equal(writes,4);
   assert(![...versions.keys()].some(key=>key.endsWith('/manifest.json')));
  }else{
   assert.equal((await ref).version_id,'v1');
   assert.equal(writes,uniqueObjects+1);
  }
  assert.equal(peak,4);assert.equal(active,0);assert.equal(early,false);
 }
});
