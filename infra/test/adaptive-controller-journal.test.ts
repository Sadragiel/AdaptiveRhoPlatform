import test from 'node:test';
import assert from 'node:assert/strict';
import {DynamoAdaptiveTickJournal} from '../lib/adaptive-controller-journal.js';
import {controllerFixture} from './fixtures/adaptive-controller.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
const signal=new AbortController().signal;
async function setup(){const f=await controllerFixture(),calls:any[]=[];let prior:any;
 const db:any={config:{region:async()=>'us-east-1',maxAttempts:async()=>1},send:async(c:any)=>{calls.push(c);return {Item:prior};}};
 const key={scopeHash:f.scopeHash,executionArn:f.scope.executionArn,sequence:0,owner:f.context.awsRequestId};
 return {...f,db,calls,key,journal:new DynamoAdaptiveTickJournal(db,'local-control',f.scope,f.scopeHash,()=>1000),row:(r:any)=>prior=r};}
test('claim is one transaction over grant, sequence cursor and unique invocation row',async()=>{
 const f=await setup();await f.journal.begin(f.key,signal);assert.equal(f.calls.length,2);
 const writes=f.calls[1].input.TransactItems;assert.equal(writes.length,3);assert.match(writes[0].ConditionCheck.ConditionExpression,/controller_scope_hash/);
 assert.equal(writes[1].Put.ConditionExpression,'attribute_not_exists(pk)');assert.equal(writes[2].Put.Item.status,'RUNNING');
});
test('lost claim ACK never reconciles into permission to execute',async()=>{
 const f=await setup();f.db.send=async(c:any)=>{f.calls.push(c);if(c.constructor.name==='TransactWriteCommand')throw Error('lost claim ACK');return {};};
 await assert.rejects(f.journal.begin(f.key,signal),/lost claim/);assert.equal(f.calls.length,2);
});
test('completion AccessDenied stops with no diagnostic read or retry',async()=>{
 const f=await setup();f.db.send=async(c:any)=>{f.calls.push(c);throw Object.assign(Error('denied'),{name:'AccessDeniedException'});};
 await assert.rejects(f.journal.complete(f.key,'{}',signal),{name:'AccessDeniedException'});assert.equal(f.calls.length,1);
});
test('completed immutable result replays without mutation; RUNNING refuses takeover',async()=>{
 const f=await setup(),row={version:'14B.adaptive-tick.1',scope_hash:f.scopeHash,execution_arn:f.scope.executionArn,sequence:0,status:'DONE',canonical:'{}',digest:contentHash(Buffer.from('{}'))};
 f.row(row);assert.deepEqual(await f.journal.begin(f.key,signal),{status:'replayed',canonical:'{}'});assert.equal(f.calls.length,1);
 f.row({...row,status:'RUNNING'});await assert.rejects(f.journal.begin(f.key,signal),/unresolved/);assert.equal(f.calls.length,2);
});
