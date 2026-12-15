import assert from 'node:assert/strict';
import { DynamoDBClient, CreateTableCommand, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { setTimeout as delay } from 'node:timers/promises';
import { InterruptionAws } from './support/interruption-aws.js';
async function main(){
  const [endpoint,mode]=process.argv.slice(2);assert.match(endpoint,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
  assert.ok(['create','resume'].includes(mode));
  const client=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'}});
  try{
    for(let i=0;;i++){try{await client.send(new ListTablesCommand({Limit:1}));break;}catch(e){if(i>=20)throw e;await delay(250);}}
    if(mode==='create')await client.send(new CreateTableCommand({TableName:'adaptive-rho-dev-control-metadata',BillingMode:'PAY_PER_REQUEST',
      AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}],KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}]}));
    const scope={experimentId:'step14b-interrupt-journal-local',configurationHash:`sha256:${'a'.repeat(64)}`,envelopeHash:'b'.repeat(64),imageDigest:`sha256:${'c'.repeat(64)}`,
      clusterArn:'arn:aws:ecs:us-east-1:000000000000:cluster/adaptive-rho-dev-execution',taskDefinitionArn:'arn:aws:ecs:us-east-1:000000000000:task-definition/adaptive-rho-dev-worker:5'};
    const forbidden={async send(){throw new Error('No ECS/SFN calls allowed');}},doc=DynamoDBDocumentClient.from(client);
    const create=()=>new InterruptionAws(scope,doc,forbidden,forbidden,()=>1000);
    const intent={experimentId:scope.experimentId,taskArn:scope.clusterArn.replace(':cluster/',':task/')+'/'+ 'd'.repeat(32),observedAt:1000};
    if(mode==='create'){
      const results=await Promise.all(Array.from({length:8},()=>create().claim(intent)));
      assert.equal(results.filter(Boolean).length,1);assert.equal(results.filter(x=>!x).length,7);
    }
    assert.equal(await create().claim(intent),false);
    console.log(JSON.stringify({passed:true,mode,realLoopbackDynamoDB:true,conditionalOnceOnly:true,awsCalls:false}));
  }finally{client.destroy();}
}
main().catch(e=>{console.error(e.name);process.exitCode=1;});
