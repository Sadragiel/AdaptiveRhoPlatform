/** One insert-only routing write for an exact Step 5 continuation authority. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,PutCommand} from '@aws-sdk/lib-dynamodb';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {ResearchFastPathMutationLog,executeResearchFastPathMutation} from './support/research-fast-path-mutation-log.js';

const root=resolve(__dirname,'../..'),[mode='',account='',arg='',approvedAuthorityHash='']=process.argv.slice(2);
assert(['apply','align','renew','status'].includes(mode));assert.match(account,/^\d{12}$/);assert.match(approvedAuthorityHash,/^sha256:[0-9a-f]{64}$/);
const directory=resolve(root,arg),allowed=relative(join(root,'artifacts/step14b'),directory);assert(allowed&&!allowed.startsWith('..')&&!allowed.includes(':'));
const authorityBytes=readFileSync(join(directory,'authority.json'));
assert.equal('sha256:'+createHash('sha256').update(authorityBytes).digest('hex'),approvedAuthorityHash,'authority bytes differ');
const load=(name:string)=>JSON.parse(readFileSync(join(directory,name),'utf8').replaceAll('<ACCOUNT_ID>',account));
const authority=load('authority.json'),routing=load('routing.redacted.json'),item=routing.item,campaign=authority.campaign;
assert.equal(authority.schemaVersion,'research-fast-path.step5-continuation-authority.1');
assert.equal(authority.limits.routingWrites,1);assert.equal(authority.limits.automaticRetries,false);
assert.equal(item.pk,`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`);assert.equal(item.sk,'BINDING');
assert.equal(contentHash(Buffer.from(JSON.stringify(item))),authority.routingItemHash);
const now=()=>Math.floor(Date.now()/1000),guard=()=>assert(now()<authority.serviceWindow.deadline-authority.serviceWindow.minimumBeforeEachWriteSeconds,'insufficient time before routing write');
const exported=JSON.parse(execFileSync('aws',['configure','export-credentials','--format','process','--profile','adaptive-rho-deploy'],
 {encoding:'utf8',windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const raw=new DynamoDBClient({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:exported.AccessKeyId,secretAccessKey:exported.SecretAccessKey,sessionToken:exported.SessionToken},
 requestHandler:{connectionTimeout:3000,requestTimeout:15000}}),ddb=DynamoDBDocumentClient.from(raw),log=new ResearchFastPathMutationLog(join(directory,'routing-journal'),campaign);
const identity={operationId:'routing-insert',target:`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,requestHash:authority.routingItemHash};
const read=async()=>{const got=(await ddb.send(new GetCommand({TableName:'adaptive-rho-dev-control-metadata',Key:{pk:item.pk,sk:item.sk},ConsistentRead:true}))).Item;return got;};
async function main(){
 const existing=await read();if(mode==='status'){console.log(JSON.stringify({status:log.status(identity),exists:!!existing,itemHash:existing?contentHash(Buffer.from(JSON.stringify(existing))):null}));return;}
 if(mode==='renew'){
  const approval=process.env.RESEARCH_FAST_PATH_WINDOW_RENEWAL_APPROVAL??'';
  const approvedOldDigests:Record<string,string>={
   'RESEARCH-FAST-PATH-SEPARATE-APPROVAL-AND-RUNTIME-WINDOW-REPAIR-20261110':'sha256:18382bc8cf062729891ccabed8ad5e5252d77f7e10fa06782093932f3a1cd61f',
   'RESEARCH-FAST-PATH-SEPARATE-RUNTIME-WINDOW-SECOND-RENEWAL-20261110':'sha256:18382bc8cf062729891ccabed8ad5e5252d77f7e10fa06782093932f3a1cd61f',
   'RESEARCH-FAST-PATH-SEPARATE-RUNTIME-WINDOW-THIRD-RENEWAL-20261110':'sha256:78d1755e57d8a845c475c2ca4edf10d7a9459947035b62b96615c6ce6433724c',
   'RESEARCH-FAST-PATH-NOVEMBER-LEDGER-15USD-AND-FOURTH-WINDOW-20261110':'sha256:631f943f4555769dd9db2b43627baa9abda4d271d8e7e29c1ea8c3433a9583f5',
   'RESEARCH-FAST-PATH-FIFTH-RUNTIME-WINDOW-AND-E2E-20261110':'sha256:db27427ff7e80a5fbca2be59f4539e9787b7e68e12be0b2ba9dcc210a220800e',
   'RESEARCH-FAST-PATH-BOUNDED-FUTURE-START-WINDOW-AND-E2E-20261110':'sha256:e5f206abb4d56564f06d4b39d48770433143192929d8285b336500d30d314d78',
   'RESEARCH-FAST-PATH-POST-STATIC-JIT-WINDOW-RENEWAL-AND-E2E-20261118':'sha256:8cd54ce2fcbfaa648f1c593413fe41877458431a66cee1401486f58253415eea',
   'RESEARCH-FAST-PATH-WATCHDOG-CONTAINER-IMAGE-REPAIR-AND-CONTINUE-20261120':'sha256:54bf94bfe470a37febb26c977dccb5ed98eb055612730ce11ac401f5b2de6c1e',
   'RESEARCH-FAST-PATH-WATCHDOG-SCAN-PAGINATION-BOUND-REPAIR-AND-CONTINUE-20261120':'sha256:54bf94bfe470a37febb26c977dccb5ed98eb055612730ce11ac401f5b2de6c1e',
   'RESEARCH-FAST-PATH-WATCHDOG-CAP-BINDING-REPAIR-AND-CONTINUE-20261120':'sha256:186549678aa0fed126effaaf0be1284ad05c56d5a33625d7a77e66ab30cfaa3e',
   'RESEARCH-FAST-PATH-WATCHDOG-ORPHAN-CAPACITY-RECOVERY-AND-CONTINUE-20261120':'sha256:a9a33b28ec52e184bd540046e71e22ec26b7f0684745ecbfde71f8df309e1c70',
  };
  const oldDigest=approvedOldDigests[approval];assert(oldDigest,'exact window-renewal approval required');
  assert(existing&&existing.digest===oldDigest,'existing routing differs from approved renewal baseline');
  const before=JSON.parse(existing.canonical),after=JSON.parse(item.canonical);
  before.launch.deadline=after.launch.deadline;before.launch.rateExpiry=after.launch.rateExpiry;
  before.launch.observerPlan.rateValidUntil=after.launch.observerPlan.rateValidUntil;
  before.dispatcher.observer.observerPlan.rateValidUntil=after.dispatcher.observer.observerPlan.rateValidUntil;
  assert.deepEqual(before,after,'routing renewal changes fields outside deadline/rate-expiry paths');
  assert.equal(after.launch.deadline-authority.serviceWindow.issuedAt,3600,'runtime window must be exactly 3600 seconds');guard();
  const renewalIdentity={...identity,operationId:'routing-runtime-window-renewal'};log.beginSession();try{
   const result=await executeResearchFastPathMutation(log,renewalIdentity,{preflight:async()=>{},
    mutate:async()=>{const reply=await ddb.send(new PutCommand({TableName:'adaptive-rho-dev-control-metadata',Item:item,ConditionExpression:'digest = :old',ExpressionAttributeValues:{':old':oldDigest}}));return {requestId:reply.$metadata.requestId??'UNKNOWN'};},
    readback:async()=>{const got=await read();assert.deepEqual(got,item,'renewed routing readback mismatch');return {observedHash:contentHash(Buffer.from(JSON.stringify(got))),confirmed:true};}});
   console.log(JSON.stringify({...result,resultStatus:result.status,status:'PASS_ROUTING_WINDOW_RENEWAL',awsWrites:result.status==='completed'?1:0}));
  }finally{log.endSession();}return;
 }
 if(mode==='align'){
  const oldDigest=process.env.RESEARCH_FAST_PATH_APPROVED_ROUTING_OLD_DIGEST,newDigest=process.env.RESEARCH_FAST_PATH_APPROVED_ROUTING_NEW_DIGEST;
  assert.equal(oldDigest,'sha256:18382bc8cf062729891ccabed8ad5e5252d77f7e10fa06782093932f3a1cd61f');
  assert.equal(newDigest,'sha256:002a7b9bd13c0f778349a7bdc2d49ebf6a686e3efd9a4eea4bbba63895e7e2fa');
  assert(existing&&existing.digest===oldDigest,'existing routing differs from the approved alignment baseline');
  assert.equal(item.digest,newDigest,'aligned routing digest differs from approval');
  const before=JSON.parse(existing.canonical),after=JSON.parse(item.canonical);before.launch.deadline=after.launch.deadline;
  assert.deepEqual(before,after,'routing alignment changes fields outside launch.deadline');
  assert.equal(after.launch.deadline,1794321961,'exact adaptive deadline required');guard();
  const alignedIdentity={...identity,operationId:'routing-deadline-alignment'};log.beginSession();try{
   const result=await executeResearchFastPathMutation(log,alignedIdentity,{preflight:async()=>{},
    mutate:async()=>{const reply=await ddb.send(new PutCommand({TableName:'adaptive-rho-dev-control-metadata',Item:item,ConditionExpression:'digest = :old',ExpressionAttributeValues:{':old':oldDigest}}));return {requestId:reply.$metadata.requestId??'UNKNOWN'};},
    readback:async()=>{const got=await read();assert.deepEqual(got,item,'aligned routing readback mismatch');return {observedHash:contentHash(Buffer.from(JSON.stringify(got))),confirmed:true};}});
   console.log(JSON.stringify({...result,resultStatus:result.status,status:'PASS_ROUTING_ALIGNMENT',awsWrites:result.status==='completed'?1:0}));
  }finally{log.endSession();}return;
 }
 log.beginSession();try{const result=await executeResearchFastPathMutation(log,identity,{preflight:async()=>{assert(!existing,'routing already exists');guard();},
  mutate:async()=>{const reply=await ddb.send(new PutCommand({TableName:'adaptive-rho-dev-control-metadata',Item:item,ConditionExpression:'attribute_not_exists(pk)'}));return {requestId:reply.$metadata.requestId??'UNKNOWN'};},
  readback:async()=>{const got=await read();assert.deepEqual(got,item,'routing readback mismatch');return {observedHash:contentHash(Buffer.from(JSON.stringify(got))),confirmed:true};}});
  console.log(JSON.stringify({...result,resultStatus:result.status,status:'PASS_ROUTING_APPLY',awsWrites:result.status==='completed'?1:0}));}finally{log.endSession();}
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>raw.destroy());
