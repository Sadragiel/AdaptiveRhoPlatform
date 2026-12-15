import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {AdaptiveWorkerHttp,adaptiveTaskCredentials,adaptiveBounded} from '../lib/adaptive-worker-http.js';
import {awaitAdaptiveWorkerReady} from '../lib/adaptive-worker-host.js';
import {fixture,hash} from './fixtures/adaptive-result.js';

// Deliberately non-AWS fake credentials. They never leave this process.
const credentials=async()=>({accessKeyId:'LOCAL_TEST_ACCESS',secretAccessKey:'local-test-secret',sessionToken:'local-test-token'});
const signal=()=>new AbortController().signal;
const json=(x:any)=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
const sha=(x:string)=>createHash('sha256').update(x).digest('hex');
async function setup(transform?:(r:any,op:string,signal:AbortSignal)=>any){
 const f=await fixture();f.d.deadline=1500;const address={url:'https://fixture.lambda-url.us-east-1.on.aws/',campaign:f.d.campaign,token:f.d.token,dispatchHash:hash(f.d)};
 const b={schemaVersion:'14B.adaptive-bootstrap.1',dispatch:JSON.stringify(f.d),session:'{}',taskId:f.expectation.taskId,maximumSamples:128,progressIntervalMilliseconds:100};
 const calls:any[]=[];const send=(async(url:any,options:any)=>{
  calls.push({url,options});const r=JSON.parse(options.body),base={schemaVersion:'14B.adaptive-gateway-response.1'};
  let result:any=r.operation==='ready'?{schemaVersion:'14B.adaptive-readiness-response.1',ready:true,dispatchHash:address.dispatchHash,deadline:f.d.deadline}:r.operation==='bootstrap'?{...base,bootstrap:JSON.stringify(b)}:r.operation==='guard'?{...base,dispatchHash:address.dispatchHash,deadline:f.d.deadline}:
   {...base,acknowledgedHash:'sha256:'+sha(r.result?JSON.stringify({canonical:r.canonical,result:r.result}):r.canonical)};
  if(transform)result=await transform(result,r.operation,options.signal);return result instanceof Response?result:json(result);
 })as typeof fetch;
 return {f,b,address,calls,client:new AdaptiveWorkerHttp(address,credentials,send,()=>1000000)};
}
test('signed HTTP bootstrap, guard and exact progress ACK; independent HMAC verification',async()=>{
 const {client,calls}=await setup();await client.bootstrap(signal());await client.guard(signal());await client.publish('{"report":1}',signal());assert.equal(calls.length,3);
 for(const {url,options:o}of calls){
  assert.equal(url,'https://fixture.lambda-url.us-east-1.on.aws/');assert.equal(o.redirect,'manual');assert.equal(o.method,'POST');
  const h=o.headers,match=/^AWS4-HMAC-SHA256 Credential=LOCAL_TEST_ACCESS\/([^,]+), SignedHeaders=([^,]+), Signature=([a-f0-9]{64})$/.exec(h.authorization)!;
  assert.ok(match);const scope=match[1],names=match[2].split(';');assert.ok(scope.endsWith('/us-east-1/lambda/aws4_request'));
  assert.equal(h['x-amz-content-sha256'],sha(o.body));assert.equal(h['x-amz-security-token'],'local-test-token');
  const canonical=['POST','/','',names.map(n=>`${n}:${h[n].trim().replace(/\s+/g,' ')}\n`).join(''),names.join(';'),sha(o.body)].join('\n');
  const sign=['AWS4-HMAC-SHA256',h['x-amz-date'],scope,sha(canonical)].join('\n');let key:Buffer=Buffer.from('AWS4local-test-secret');
  for(const part of scope.split('/'))key=createHmac('sha256',key).update(part).digest();
  assert.equal(createHmac('sha256',key).update(sign).digest('hex'),match[3]);
 }
 await assert.rejects(()=>client.bootstrap(signal()),/single-attempt/);
});
for(const url of ['http://fixture.lambda-url.us-east-1.on.aws/','https://evil.example/','https://fixture.lambda-url.us-west-2.on.aws/',
 'https://fixture.lambda-url.us-east-1.on.aws/?x=1','https://user@fixture.lambda-url.us-east-1.on.aws/','https://fixture.lambda-url.us-east-1.on.aws/x'])
 test('rejects non-pinned URL '+url,async()=>{const {address}=await setup();assert.throws(()=>new AdaptiveWorkerHttp({...address,url},credentials));});
test('no progress or guard before bootstrap',async()=>{const {client,calls}=await setup();await assert.rejects(()=>client.guard(signal()));await assert.rejects(()=>client.publish('{}',signal()));assert.equal(calls.length,0);});
for(const code of [301,307,403,429,500])test(`HTTP ${code} fails once without redirect/retry`,async()=>{
 const {client,calls}=await setup(()=>new Response('do not expose remote details',{status:code,headers:{location:'https://evil.example'}}));
 await assert.rejects(()=>client.bootstrap(signal()),e=>{if(code===403)assert.equal((e as Error).name,'AccessDenied');assert.ok(!(e as Error).message.includes('remote details'));return true;});
 await assert.rejects(()=>client.bootstrap(signal()));assert.equal(calls.length,1);
});
for(const field of ['dispatch','taskId','maximumSamples','session'])test('bootstrap rejects mismatched '+field,async()=>{
 const {client}=await setup(r=>{const b=JSON.parse(r.bootstrap);b[field]=field==='maximumSamples'?129:'wrong';r.bootstrap=JSON.stringify(b);return r;});
 await assert.rejects(()=>client.bootstrap(signal()));
});
test('ACK or guard corruption rejected',async()=>{
 const {client}=await setup((r,op)=>op==='guard'?{...r,deadline:1}:op==='progress'?{...r,acknowledgedHash:hash('wrong')}:r);
 await client.bootstrap(signal());await assert.rejects(()=>client.guard(signal()));await assert.rejects(()=>client.publish('{}',signal()));
});
test('response size/type/extra fields rejected',async()=>{
 for(const f of [()=>new Response('x',{headers:{'content-type':'text/plain'}}),()=>new Response('x',{headers:{'content-type':'application/json','content-length':'1048577'}}),
  (r:any)=>({...r,untrusted:true}),()=>new Response('x'.repeat(1048577),{headers:{'content-type':'application/json'}})]){
  const {client}=await setup(f);await assert.rejects(()=>client.bootstrap(signal()));
 }
});
test('lost bootstrap reply cannot trigger a second computation',async()=>{
 const {address}=await setup();let calls=0;const c=new AdaptiveWorkerHttp(address,credentials,(async()=>{calls++;throw Error('lost reply');})as typeof fetch,()=>1000000);
 await assert.rejects(()=>c.bootstrap(signal()));await assert.rejects(()=>c.bootstrap(signal()));assert.equal(calls,1);
});
test('one gateway POST survives the observed cold call and transport latency',async()=>{
 const {client,calls}=await setup(async(result,op,abort)=>{
  assert.equal(op,'bootstrap');
  await delay(5750,undefined,{signal:abort});
  return result;
 });
 await client.bootstrap(signal());
 assert.equal(calls.length,1);
 await assert.rejects(()=>client.bootstrap(signal()),/single-attempt/);
});
test('gateway request allowance never extends the enclosing task cancellation',async()=>{
 const {client,calls}=await setup(async(_result,_op,abort)=>{
  await delay(60000,undefined,{signal:abort});
  assert.fail('outer cancellation was ignored');
 });
 await assert.rejects(()=>adaptiveBounded(signal(),30,bounded=>client.bootstrap(bounded)),/cancelled or timed out/);
 assert.equal(calls.length,1);
 await assert.rejects(()=>client.bootstrap(signal()),/single-attempt/);
});
test('aborted request sends nothing; bounded wait stops even ignoring signal',async()=>{
 const {client,calls}=await setup(),abort=new AbortController();abort.abort();await assert.rejects(()=>client.bootstrap(abort.signal));assert.equal(calls.length,0);
 await assert.rejects(()=>adaptiveBounded(signal(),5,async()=>new Promise(()=>{})),/timed out/);
});
test('credentials: cache, coalesced refresh, no expired fallback',async()=>{
 let now=1000000,calls=0;const env={AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:'/v2/credentials/abcd-1234'};
 const load=async()=>{calls++;return {...await credentials(),expiration:new Date(now+120000)};};
 const provider=adaptiveTaskCredentials(env,load,()=>now);await Promise.all([provider(),provider()]);assert.equal(calls,1);
 now+=61000;await provider();assert.equal(calls,2);
 env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI='/v2/credentials/ffff';await assert.rejects(()=>provider());assert.equal(calls,2);
 const expired=adaptiveTaskCredentials({AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:'/v2/credentials/abcd'},async()=>({...await credentials(),expiration:new Date(0)}));
 await assert.rejects(()=>expired());
});
for(const key of ['AWS_ACCESS_KEY_ID','AWS_PROFILE','AWS_CONTAINER_CREDENTIALS_FULL_URI','AWS_CONTAINER_AUTHORIZATION_TOKEN',
 'AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE','AWS_WEB_IDENTITY_TOKEN_FILE','AWS_ROLE_ARN'])test('credentials reject ambient '+key,()=>{
 assert.throws(()=>adaptiveTaskCredentials({AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:'/v2/credentials/abcd',[key]:'untrusted'},credentials));
});
test('credentials do not fall back after metadata failure',async()=>{
 let calls=0;const p=adaptiveTaskCredentials({AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:'/v2/credentials/abcd'},async()=>{calls++;throw Error('offline');});
 await assert.rejects(()=>p());assert.equal(calls,1);
});
test('readiness is a separate read-only schema before the single bootstrap',async()=>{
 const {client,calls}=await setup();await awaitAdaptiveWorkerReady(client,signal());assert.equal(calls.length,1);
 assert.equal(JSON.parse(calls[0].options.body).schemaVersion,'14B.adaptive-readiness-request.1');
 await client.bootstrap(signal());await assert.rejects(()=>client.ready(signal()));assert.equal(calls.length,2);
});
test('readiness waits only for explicit false, never retries any error',async()=>{
 let count=0;await awaitAdaptiveWorkerReady({ready:async()=>++count>1},signal());assert.equal(count,2);
 count=0;await assert.rejects(()=>awaitAdaptiveWorkerReady({ready:async()=>{count++;throw Object.assign(Error('denied'),{name:'AccessDenied'});}},signal()),{name:'AccessDenied'});assert.equal(count,1);
});
test('readiness has an eight-probe hard cap',async()=>{
 let count=0;await assert.rejects(()=>awaitAdaptiveWorkerReady({ready:async()=>{count++;return false;}},signal()),/exhausted/);assert.equal(count,8);
});
test('readiness refuses unbound reply or unlimited deadline',async()=>{
 for(const mutate of [(r:any)=>({...r,ready:1}),(r:any)=>({...r,dispatchHash:hash('wrong')}),(r:any)=>({...r,deadline:5000})]){
  const {client}=await setup(mutate);await assert.rejects(()=>client.ready(signal()));
 }
});

test('transport enforces all per-start request caps even if caller loops',async()=>{
 const f=await setup();f.b.maximumSamples=2;
 for(let i=0;i<8;i++)await f.client.ready(signal());
 await assert.rejects(()=>f.client.ready(signal()),/allowance/);
 await f.client.bootstrap(signal());
 for(let i=0;i<5;i++)await f.client.guard(signal());
 await assert.rejects(()=>f.client.guard(signal()),/allowance/);
 await Promise.all([f.client.publish('{}',signal()),f.client.publish('{}',signal())]);
 await assert.rejects(()=>f.client.publish('{}',signal()),/allowance/);
 assert.equal(f.calls.length,16); // 8 ready + 1 bootstrap + 3 fixed guards + 2*(2 reports).
});

test('lost reply consumes request allowance; AccessDenied closes all operations',async()=>{
 const f=await setup((r,op)=>op==='ready'?new Response('denied',{status:403}):r);
 await assert.rejects(()=>f.client.ready(signal()),{name:'AccessDenied'});
 await assert.rejects(()=>f.client.bootstrap(signal()));assert.equal(f.calls.length,1);
 const g=await setup((r,op)=>op==='progress'?new Response('lost',{status:500}):r);g.b.maximumSamples=2;
 await g.client.bootstrap(signal());await assert.rejects(()=>g.client.publish('{}',signal()));await assert.rejects(()=>g.client.publish('{}',signal()));
 await assert.rejects(()=>g.client.publish('{}',signal()),/allowance/);assert.equal(g.calls.length,3);
});

test('final progress binds both the sealed sample and returned object version in one POST',async()=>{
 const {client,calls,f}=await setup(),d=f.d,sha256=hash('result');
 const result={key:'adaptive/'+d.campaign+'/'+d.epochId+'/results/'+d.token+'/'+sha256.slice(7)+'.json',
  version:'published-version',sha256,bytes:52};
 await client.bootstrap(signal());
 await client.publish('{}',signal(),result);
 assert.equal(calls.length,2);
 assert.deepEqual(JSON.parse(calls[1].options.body).result,result);
});
