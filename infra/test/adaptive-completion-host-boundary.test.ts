import test from 'node:test';
import assert from 'node:assert/strict';
import {GetCommand} from '@aws-sdk/lib-dynamodb';
import {RunTaskCommand,DescribeTasksCommand} from '@aws-sdk/client-ecs';
import {boundedCompletionClient,adaptiveCompletionCredentials,parseAdaptiveCompletionProfile} from '../lib/adaptive-completion-host.js';
import {contentHash} from '../lib/cloud-worker-contract.js';
test('all completion SDK clients share call cap and AccessDenied poison',async()=>{let sends=0,deny=false;const client:any={config:{},send:async()=>{sends++;if(deny)throw Object.assign(Error('denied'),{name:'AccessDeniedException'});return{};}},
 budget={remaining:2,denied:false},signal=new AbortController().signal,ecs=boundedCompletionClient(client,'ecs',signal,budget),db=boundedCompletionClient(client,'db',signal,budget);
 await assert.rejects(ecs.send(new RunTaskCommand({taskDefinition:'synthetic-forbidden'})));assert.equal(sends,0);
 await ecs.send(new DescribeTasksCommand({tasks:[]}));deny=true;await assert.rejects(db.send(new GetCommand({TableName:'x',Key:{pk:'x'}})),{name:'AccessDeniedException'});
 deny=false;await assert.rejects(ecs.send(new DescribeTasksCommand({tasks:[]})));assert.equal(sends,2);assert.equal(budget.remaining,0);assert.equal(budget.denied,true);
});
test('completion credentials reject ambient operator/profile, wrong function/version/region',()=>{
 const e={AWS_REGION:'us-east-1',AWS_LAMBDA_FUNCTION_NAME:'adaptive-rho-dev-adaptive-completion',AWS_LAMBDA_FUNCTION_VERSION:'1',AWS_ACCESS_KEY_ID:'synthetic',AWS_SECRET_ACCESS_KEY:'synthetic',AWS_SESSION_TOKEN:'synthetic'};
 assert.equal(adaptiveCompletionCredentials(e,'1').sessionToken,'synthetic');
 for(const extra of [{AWS_PROFILE:'operator'},{AWS_REGION:'eu-central-1'},{AWS_LAMBDA_FUNCTION_VERSION:'2'},{AWS_SESSION_TOKEN:''},{AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:'/v2/foo'}])assert.throws(()=>adaptiveCompletionCredentials({...e,...extra},'1'));
});
test('deployment profile is closed, pinned and requires explicit execution environment',()=>{
 const h='sha256:'+'a'.repeat(64),p={schemaVersion:'14B.adaptive-completion-profile.1',account:'000000000000',parents:['v2-unit'],producerImageDigest:h,runtimeHash:h,runtimeInventoryHash:h,validatorSourceHash:h,executionEnvironment:'local-simulation'},
 parse=(v:any)=>{const raw=JSON.stringify(v);return parseAdaptiveCompletionProfile(raw,contentHash(Buffer.from(raw)));};assert.equal(parse(p).parents.length,1);
 for(const extra of [{executionEnvironment:'unknown'},{parents:[]},{parents:['v2-unit','v2-unit']},{account:'000000000000\n'},{producerImageDigest:'mutable'},{extra:true}])assert.throws(()=>parse({...p,...extra}));
 assert.throws(()=>parseAdaptiveCompletionProfile(JSON.stringify(p),'sha256:'+'9'.repeat(64)));
});
