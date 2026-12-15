import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {DynamoDBClient,CreateTableCommand,ListTablesCommand} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,PutCommand} from '@aws-sdk/lib-dynamodb';
import {LeaseTransport} from '../lib/cloud-worker-leases.js';
import {InterruptionReadiness,readyForInterruption} from '../lib/interruption-readiness.js';
import {readyTestSpecHash} from '../lib/ready-interruption-hook.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
async function main(){
 const [endpoint,inputPath,mode]=process.argv.slice(2);assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
 assert.ok(['create','wait','verify'].includes(mode));const input=await readFile(inputPath),b=JSON.parse(input.toString());
 const work={experimentId:b.experiment_id,configurationHash:b.configuration_hash,taskClass:'execution' as const};
 assert.equal(work.experimentId,'step14b-interrupt-local-container');
 const specSha256=readyTestSpecHash({version:'ready-interruption-v1',work,inputSha256:contentHash(input),codeRevision:b.code_revision,holdSeconds:120});
 const raw=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:2000,requestTimeout:5000},
 credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'}});
 try{
  for(let i=0;;i++){try{await raw.send(new ListTablesCommand({Limit:1}));break;}catch(e){if(i>=30)throw e;await delay(250);}}
  const doc=DynamoDBDocumentClient.from(raw),leases=new LeaseTransport(doc,'adaptive-rho-dev-control-metadata',0),ready=new InterruptionReadiness(doc);
  if(mode==='create'){
   await raw.send(new CreateTableCommand({TableName:'adaptive-rho-dev-control-metadata',BillingMode:'PAY_PER_REQUEST',
   AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}],KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}]}));
   await doc.send(new PutCommand({TableName:'adaptive-rho-dev-control-metadata',Item:{pk:`EXPERIMENT#${work.experimentId}`,sk:'METADATA',status:'EXECUTION_QUEUED',configuration_hash:work.configurationHash},ConditionExpression:'attribute_not_exists(pk)'}));
  }else{
   const r=await ready.read({work,specSha256});assert.ok(r);let l=await leases.inspect(work);assert.ok(l);
   const now=()=>Math.floor(Date.now()/1000);
   if(mode==='wait'){
    assert.equal(l.fence,1);assert.equal(l.status,'RUNNING');assert.equal(l.owner,r.owner);
    assert.ok(l.lease_expires<=now()+60);console.log('WAITING_FOR_REAL_CONTAINER_LEASE_EXPIRY');
    while(now()<=l.lease_expires)await delay(1000);
    assert.equal(readyForInterruption(r,l,now(),specSha256),false);
   }else{
    assert.equal(l.fence,2);assert.equal(l.status,'COMPLETE');assert.notEqual(l.owner,r.owner);
    assert.equal(readyForInterruption(r,l,now(),specSha256),false);
    await assert.rejects(leases.heartbeat(work,{owner:r.owner,fence:1},now()));
   }
  }
  console.log(JSON.stringify({passed:true,mode,realLeases:true,awsCalls:false}));
 }finally{raw.destroy();}
}
main().catch(e=>{console.error(e.name);process.exitCode=1;});
