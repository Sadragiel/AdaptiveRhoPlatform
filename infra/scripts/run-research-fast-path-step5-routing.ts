/** One insert-only routing write behind the fast-path append-only mutation log. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,GetCommand,PutCommand} from '@aws-sdk/lib-dynamodb';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {ResearchFastPathMutationLog,executeResearchFastPathMutation} from './support/research-fast-path-mutation-log.js';

const root=resolve(__dirname,'../..'),[mode='',account='',arg='']=process.argv.slice(2),campaign='v2-adaptive-e2e-20261009125600';
assert(['preflight','apply','status'].includes(mode));assert.match(account,/^\d{12}$/);
const directory=resolve(root,arg),allowed=relative(join(root,'artifacts/step14b'),directory);assert(allowed&&!allowed.startsWith('..')&&!allowed.includes(':'));
const load=(name:string)=>JSON.parse(readFileSync(join(directory,name),'utf8').replaceAll('<ACCOUNT_ID>',account));
const authority=load('authority.json'),routing=load('routing.redacted.json'),item=routing.item;
assert.equal(authority.requestHash,'sha256:c4b4710917cb6f4a642fdd2652cde511a2cfa4cc2382ae7283c605a5f5ac53fb');
assert.equal(item.pk,`SCIENTIFIC_UPSTREAM_RUNTIME#${campaign}`);assert.equal(item.sk,'BINDING');
assert.equal(contentHash(Buffer.from(JSON.stringify(item))),authority.routingItemHash);
const now=()=>Math.floor(Date.now()/1000),guard=()=>{assert(now()<authority.serviceWindow.deadline-1800,'insufficient time before routing write');};
const exported=JSON.parse(execFileSync('aws',['configure','export-credentials','--format','process','--profile','adaptive-rho-deploy'],
 {encoding:'utf8',windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const raw=new DynamoDBClient({region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:exported.AccessKeyId,secretAccessKey:exported.SecretAccessKey,sessionToken:exported.SessionToken},
 requestHandler:{connectionTimeout:3000,requestTimeout:15000}}),ddb=DynamoDBDocumentClient.from(raw),log=new ResearchFastPathMutationLog(join(directory,'routing-journal'),campaign);
const identity={operationId:'routing-insert',target:`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,requestHash:authority.routingItemHash};
const read=async()=>{const got=(await ddb.send(new GetCommand({TableName:'adaptive-rho-dev-control-metadata',Key:{pk:item.pk,sk:item.sk},ConsistentRead:true}))).Item;return got;};
async function main(){
 const existing=await read();if(mode==='status'){console.log(JSON.stringify({status:log.status(identity),exists:!!existing,itemHash:existing?contentHash(Buffer.from(JSON.stringify(existing))):null}));return;}
 if(mode==='preflight'){assert(!existing,'routing already exists');guard();console.log(JSON.stringify({status:'PASS_ROUTING_PREFLIGHT',awsWrites:0}));return;}
 log.beginSession();try{const result=await executeResearchFastPathMutation(log,identity,{preflight:async()=>{assert(!await read(),'routing already exists');guard();},
  mutate:async()=>{const reply=await ddb.send(new PutCommand({TableName:'adaptive-rho-dev-control-metadata',Item:item,ConditionExpression:'attribute_not_exists(pk)'}));return {requestId:reply.$metadata.requestId??'UNKNOWN'};},
  readback:async()=>{const got=await read();assert.deepEqual(got,item,'routing readback mismatch');return {observedHash:contentHash(Buffer.from(JSON.stringify(got))),confirmed:true};}});
  console.log(JSON.stringify({...result,resultStatus:result.status,status:'PASS_ROUTING_APPLY',awsWrites:result.status==='completed'?1:0}));}finally{log.endSession();}
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>raw.destroy());
