/** Lazy AWS implementation for the release transport; importing/constructing it
 * does NOT contact AWS. There is deliberately no executable deployment entry
 * point until the grouped permission/cost proposal is complete and approved. */
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {S3Client,GetObjectCommand,PutObjectCommand,GetBucketVersioningCommand,GetBucketEncryptionCommand} from '@aws-sdk/client-s3';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';

const reads=new Set(['sts:get-caller-identity','cloudformation:describe-stacks','cloudformation:get-template','cloudformation:list-stack-resources',
  'cloudformation:describe-change-set','cloudformation:describe-stack-events','ecs:list-tasks','ecs:describe-task-definition',
  'stepfunctions:list-executions','stepfunctions:describe-state-machine','lambda:get-function','lambda:get-function-concurrency','lambda:get-function-event-invoke-config','lambda:get-alias',
  'iam:get-role','iam:list-role-policies','iam:list-attached-role-policies','iam:get-role-policy','iam:get-policy','iam:get-policy-version',
  'events:describe-rule','events:list-targets-by-rule','cloudwatch:describe-alarms','lambda:get-function-url-config','lambda:get-policy','dynamodb:get-item']);
const writes=new Set(['cloudformation:create-change-set','cloudformation:execute-change-set','s3:put-object','dynamodb:put-item']);
const s3Reads=new Set(['s3:get-object','s3:get-bucket-versioning','s3:get-bucket-encryption']);
// One strict phase can need ~640 reads/writes before optional status polls.
// A four-phase production cutover therefore has its own 4,000-call ceiling;
// this bounds operator API calls, not workers, launches or dollar reservations.
export const adaptiveReleaseDefaultCallLimit=1000;
export const adaptiveReleaseProductionCallLimit=4000;
export type AwsReleaseSessionOptions={account:string;allowMutations:boolean;maximumCalls?:number;
  /** Synchronous, fail-closed check run at the last local boundary before an
   * authorized AWS write. It must not perform I/O or mutate durable state. */
  beforeWrite?:(operation:string)=>void;
  parallelIamReads?:boolean};
/** Credentials are refreshed only before a new adapter call. A failed call is
 * never retried, so refreshing a short-lived role session cannot duplicate an
 * AWS mutation or weaken the durable intent/ACK protocol. */
export function adaptiveReleaseCredentialIsFresh(expiration:unknown,now=Date.now()){
  return typeof expiration==='string'&&Number.isFinite(Date.parse(expiration))&&Date.parse(expiration)>now+60000;
}
/** A content-addressed object not existing is an expected reconciliation
 * result, not a poisoned AWS session. Keep this deliberately narrower than a
 * message match: AccessDenied and every non-404 SDK failure still stop the
 * whole session. */
export function adaptiveReleaseExpectedS3Absence(op:string,error:unknown){
  const e=error as {$metadata?:{httpStatusCode?:number};name?:string;Code?:string};
  return op==='s3:get-object'&&e?.$metadata?.httpStatusCode===404&&
    (e.name==='NoSuchKey'||e.Code==='NoSuchKey'||e.name==='NotFound'||e.Code==='NotFound');
}
/** Artifact access is read-only and version-qualified. It cannot publish,
 * enumerate arbitrary objects, fall back to latest, or use a foreign bucket. */
export function adaptiveReleaseS3Scope(account:string,op:string,input:Record<string,unknown>){
  assert.equal(input.ExpectedBucketOwner,account);
  if(input.Bucket===`adaptive-rho-dev-artifacts-${account}-us-east-1`){
    assert(['s3:get-object','s3:put-object'].includes(op));assert.match(String(input.Key),/^(?:adaptive-launch|scientific-v2\/launch-plans)\/v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}\/[a-f0-9]{64}\.json$/);
    assert(!/[\r\n]/.test(String(input.Key)));
    if(op==='s3:get-object'){
      if('VersionId' in input){assert(typeof input.VersionId==='string'&&input.VersionId.length>0&&input.VersionId.length<=1024&&input.VersionId!=='null');assert(!/[\x00-\x1f\x7f]/.test(input.VersionId));}
      else assert.match(String(input.Key),/^(?:adaptive-launch|scientific-v2\/launch-plans)\//,'only a content-addressed release object may reconcile without a version');
      assert.equal(input.ChecksumMode,'ENABLED');
    }else {assert.equal(input.IfNoneMatch,'*');assert.equal(input.ServerSideEncryption,'AES256');assert.equal(input.ContentType,'application/json');assert(input.Body instanceof Uint8Array||Buffer.isBuffer(input.Body));}
    return 'artifact' as const;
  }
  assert.equal(input.Bucket,`cdk-hnb659fds-assets-${account}-us-east-1`);
  if('Key' in input)assert.match(String(input.Key),/^adaptive-release\/[a-z-]+\/[a-f0-9]{64}\.json$/);
  if(op==='s3:put-object')assert.equal(input.IfNoneMatch,'*');return 'cdk' as const;
}
export function adaptiveReleaseIamReadScope(account:string,op:string,input:Record<string,unknown>){
  assert(reads.has(op)&&op.startsWith('iam:'));
  if(['iam:get-policy','iam:get-policy-version'].includes(op)){
    assert.match(String(input.PolicyArn),new RegExp(`^arn:aws:iam::${account}:policy/(?:adaptive-rho-dev-[a-z0-9-]+|AdaptiveRho[A-Za-z0-9_+=,.@-]{1,104})$`));
    if(op==='iam:get-policy-version'){assert.match(String(input.VersionId),/^v[1-9][0-9]*(?:\.[A-Za-z0-9-]*)?$/);assert(!/[\r\n]/.test(String(input.VersionId)));}
  }else {assert.match(String(input.RoleName),new RegExp(`^(?:adaptive-rho-dev-[a-z0-9-]+|AdaptiveRhoPlatformDeploymentRole|cdk-hnb659fds-cfn-exec-role-${account}-us-east-1)$`));
    if(op==='iam:get-role-policy')assert.match(String(input.PolicyName),/^[A-Za-z0-9_+=,.@-]{1,128}$/);}
}
export function adaptiveReleaseCutoverReadScope(account:string,op:string,input:Record<string,unknown>){
  if(op==='events:describe-rule')assert.deepEqual(input,{Name:'adaptive-rho-dev-execution-watchdog-tick'});
  else if(op==='events:list-targets-by-rule')assert.deepEqual(input,{Rule:'adaptive-rho-dev-execution-watchdog-tick',Limit:100});
  else if(op==='cloudwatch:describe-alarms')assert.deepEqual(input,{AlarmNames:['adaptive-rho-dev-execution-watchdog-errors']});
  else if(op==='lambda:get-function-url-config')assert.deepEqual(input,{FunctionName:'adaptive-rho-dev-adaptive-gateway',Qualifier:'worker-ingress'});
  else if(op==='lambda:get-policy'){assert.deepEqual(Object.keys(input),['FunctionName']);assert.match(String(input.FunctionName),new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-watchdog:[1-9][0-9]{0,8}$`));assert(!/[\r\n]/.test(String(input.FunctionName)));}
  else if(op==='lambda:get-function-event-invoke-config'){assert.deepEqual(Object.keys(input).sort(),['FunctionName','Qualifier']);assert.equal(input.FunctionName,'adaptive-rho-dev-adaptive-watchdog');assert.match(String(input.Qualifier),/^[1-9][0-9]{0,8}$/);}
  else if(op==='dynamodb:get-item'){assert.deepEqual(Object.keys(input).sort(),['ConsistentRead','Key','TableName']);assert.equal(input.TableName,'adaptive-rho-dev-control-metadata');assert.equal(input.ConsistentRead,true);
    const key=input.Key as any;assert.deepEqual(Object.keys(key).sort(),['pk','sk']);assert.deepEqual(Object.keys(key.pk),['S']);assert.deepEqual(key.sk,{S:'BINDING'});
    assert.match(key.pk.S,/^SCIENTIFIC_UPSTREAM_RUNTIME#v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);assert(!/[\r\n]/.test(key.pk.S));}
}
function adaptiveReleaseUsesDeployRole(account:string,op:string,input:Record<string,unknown>){
 if(op.startsWith('cloudformation:'))return true;
 if(op!=='stepfunctions:describe-state-machine')return false;
 const allowed=new Set([
  `arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-finalizer-companion`,
  `arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-launch`,
 ]);
 return allowed.has(String(input.stateMachineArn));
}
export function adaptiveReleaseAuxiliaryWriteScope(account:string,op:string,input:Record<string,unknown>){
  if(op!=='dynamodb:put-item')return;
  assert.deepEqual(Object.keys(input).sort(),['ConditionExpression','Item','ReturnConsumedCapacity','TableName'].sort());
  assert.equal(input.TableName,'adaptive-rho-dev-control-metadata');assert.equal(input.ConditionExpression,'attribute_not_exists(pk) AND attribute_not_exists(sk)');assert.equal(input.ReturnConsumedCapacity,'NONE');
  const item=input.Item as any;assert(item&&typeof item==='object'&&!Array.isArray(item));const row=Object.fromEntries(Object.entries<any>(item).map(([k,v])=>{assert.deepEqual(Object.keys(v),['S']);assert.equal(typeof v.S,'string');return[k,v.S];}));
  assert.match(row.pk,/^SCIENTIFIC_UPSTREAM_RUNTIME#v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);assert.equal(row.sk,'BINDING');
  assert.equal(row.version,'14B.scientific-upstream-registry.1');assert.equal(row.state,'SEALED');for(const key of ['profile_hash','digest'])assert.match(row[key],/^sha256:[a-f0-9]{64}$/);
  assert(row.canonical.length<=16384&&!/[\r\n]/.test(row.pk));
}
/** Dependency injection is limited to the local subprocess/SDK boundary for
 * tests; production uses the fixed AWS CLI and regional S3 SDK clients. */
export function adaptiveReleaseCliRequest(operation:string,input:Record<string,unknown>,env:NodeJS.ProcessEnv,operator:boolean){
  assert(reads.has(operation)||writes.has(operation)||operation==='sts:assume-role');assert(!operation.startsWith('s3:'));
  const [service,action]=operation.split(':');
  const clean:NodeJS.ProcessEnv={};
  for(const [k,v] of Object.entries(env))if(!/^AWS_/i.test(k))clean[k]=v;
  if(!operator)for(const k of ['AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','AWS_SESSION_TOKEN']){assert(env[k]);clean[k]=env[k];}
  Object.assign(clean,{AWS_MAX_ATTEMPTS:'1',AWS_RETRY_MODE:'standard',AWS_EC2_METADATA_DISABLED:'true',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',AWS_CLI_AUTO_PROMPT:'off'});
  return {command:'aws',args:[service,action,'--cli-input-json',JSON.stringify(input),...(operator?['--profile','adaptive-rho-deploy']:[]),
    '--region','us-east-1','--output','json','--no-cli-pager','--no-paginate'],env:clean};
}
export function createAdaptiveReleaseAwsSession(options:AwsReleaseSessionOptions):ReleaseAwsCall {
  assert.match(options.account,/^\d{12}$/);assert.equal(options.account.length,12);assert.equal(typeof options.allowMutations,'boolean');
  const limit=options.maximumCalls??adaptiveReleaseDefaultCallLimit;
  assert(Number.isSafeInteger(limit)&&limit>=1&&limit<=adaptiveReleaseProductionCallLimit);
  let count=0,stopped=false;const credentials=new Map<string,any>();
  function cli(op:string,input:Record<string,unknown>,credential?:any){
    assert(++count<=limit,'release AWS call bound exceeded');
    const request=adaptiveReleaseCliRequest(op,input,credential?{...process.env,AWS_ACCESS_KEY_ID:credential.AccessKeyId,
      AWS_SECRET_ACCESS_KEY:credential.SecretAccessKey,AWS_SESSION_TOKEN:credential.SessionToken}:process.env,!credential);
    try {if(writes.has(op))options.beforeWrite?.(op);
      const raw=execFileSync(request.command,request.args,{env:request.env,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6,stdio:['ignore','pipe','pipe']});
      return raw.trim()?JSON.parse(raw):{};
    }catch(error:any){
      // Do not propagate child_process's credential-bearing options or raw stdout.
      const message=String(error.stderr??error.message??'AWS CLI failed').replace(/\b\d{12}\b/g,'<ACCOUNT_ID>')
        .replace(/(?:AKIA|ASIA)[A-Z0-9]{16}/g,'<REDACTED_ACCESS_KEY>');
      throw Error(`${op}: ${message.slice(0,4000)}`);
    }
  }
  async function readIam(op:string,input:Record<string,unknown>){
    const request=adaptiveReleaseCliRequest(op,input,process.env,true);
    const args=[...request.args,'--cli-connect-timeout','8','--cli-read-timeout','15'];
    const run=promisify(execFile);
    for(const attempt of [1,2]){
      assert(++count<=limit,'release AWS call bound exceeded');
      try{
        const {stdout}=await run(request.command,args,{
         env:request.env,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16e6});
        return stdout.trim()?JSON.parse(stdout):{};
      }catch(error:any){
        // These are allowlisted IAM reads. AWS mutations remain single shot.
        const stderr=String(error.stderr??'');
        if(attempt===1&&/\b(?:Connect|Read) timeout on endpoint URL:\s*"https:\/\/iam\.amazonaws\.com\/?"/.test(stderr)){
          await new Promise(resolve=>setTimeout(resolve,450));
          continue;
        }
        const message=(stderr||String(error.message??'AWS CLI failed')).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>')
         .replace(/(?:AKIA|ASIA)[A-Z0-9]{16}/g,'<REDACTED_ACCESS_KEY>');
        throw Error(`${op}: ${message.slice(0,4000)}`);
      }
    }
    throw Error('bounded IAM read exhausted');
  }
  function assume(kind:'deploy-role'|'file-publishing-role'){
    if(credentials.has(kind)){const c=credentials.get(kind);if(adaptiveReleaseCredentialIsFresh(c.Expiration))return c;credentials.delete(kind);}
    const c=cli('sts:assume-role',{RoleArn:`arn:aws:iam::${options.account}:role/cdk-hnb659fds-${kind}-${options.account}-us-east-1`,
      RoleSessionName:'adaptive-release-transport',DurationSeconds:900}).Credentials;
    assert(c?.AccessKeyId&&c.SecretAccessKey&&c.SessionToken&&adaptiveReleaseCredentialIsFresh(c.Expiration));credentials.set(kind,c);return c;
  }
  function artifactCredentials(){
    const prior=credentials.get('artifact-read');if(prior&&adaptiveReleaseCredentialIsFresh(prior.Expiration))return prior;
    credentials.delete('artifact-read');
    assert(++count<=limit);const clean=adaptiveReleaseCliRequest('sts:get-caller-identity',{},process.env,true).env;
    let c:any;
    try{c=JSON.parse(execFileSync('aws',['configure','export-credentials','--profile','adaptive-rho-deploy','--format','process'],
      {env:clean,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:1e6,stdio:['ignore','pipe','pipe']}));}
    catch{throw Error('Artifact read credential acquisition failed; credential output suppressed');}
    assert(c?.AccessKeyId&&c.SecretAccessKey&&c.SessionToken&&adaptiveReleaseCredentialIsFresh(c.Expiration),'temporary artifact read credentials required');
    credentials.set('artifact-read',c);return c;
  }
  return async(op,input)=>{
    assert(!stopped,'release session stopped');
    try {
      assert(reads.has(op)||writes.has(op)||s3Reads.has(op),'release API is outside the allowlist');
      if(writes.has(op))assert(options.allowMutations,'AWS writes not authorized for this session');
      if(op.startsWith('iam:')){
        adaptiveReleaseIamReadScope(options.account,op,input);
        if(options.parallelIamReads)return await readIam(op,input);
      }
      adaptiveReleaseCutoverReadScope(options.account,op,input);
      adaptiveReleaseAuxiliaryWriteScope(options.account,op,input);
      if(op.startsWith('cloudformation:'))assert(['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'].includes(String(input.StackName)));
      if(op.startsWith('s3:')){
        const scope=adaptiveReleaseS3Scope(options.account,op,input),c=scope==='cdk'?assume('file-publishing-role'):artifactCredentials();assert(++count<=limit);
        const client=new S3Client({region:'us-east-1',endpoint:'https://s3.us-east-1.amazonaws.com',maxAttempts:1,
          requestHandler:{connectionTimeout:3000,requestTimeout:15000},credentials:{accessKeyId:c.AccessKeyId,secretAccessKey:c.SecretAccessKey,sessionToken:c.SessionToken}});
        try {
          const command=op==='s3:get-object'?new GetObjectCommand(input as any):op==='s3:put-object'?new PutObjectCommand(input as any):
            op==='s3:get-bucket-versioning'?new GetBucketVersioningCommand(input as any):new GetBucketEncryptionCommand(input as any);
          if(writes.has(op))options.beforeWrite?.(op);
          const result:any=await client.send(command as any);
          if(op==='s3:get-object'){assert(Number.isSafeInteger(result.ContentLength)&&result.ContentLength>=0&&result.ContentLength<=(scope==='artifact'?262144:1_000_000));
            result.Body=await result.Body.transformToByteArray();}
          delete result.$metadata;return result;
        }finally{client.destroy();}
      }
      return cli(op,input,adaptiveReleaseUsesDeployRole(options.account,op,input)?assume('deploy-role'):undefined);
    }catch(e){if(!adaptiveReleaseExpectedS3Absence(op,e))stopped=true;throw e;}
  };
}
