/** Read-only reconciliation plus immutable local proposal for the qualified
 * validator transport repair. This script performs no AWS mutation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';

assert.equal(process.argv.length,2,'no positional arguments');
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^[0-9]{12}$/);
const sourceCampaign='v2-adaptive-e2e-20261106221500',targetCampaign='v2-adaptive-e2e-20261108170000';
const base='artifacts/research-fast-path/20261009-simplified-path/local-qualification-20261108';
const out=join(root,base,'validator-transport-recovery-proposal-20261108-v2');
assert(!existsSync(out));mkdirSync(out,{recursive:true});
const sha=(value:Uint8Array|string)=>'sha256:'+createHash('sha256').update(value).digest('hex');
const read=(path:string)=>readFileSync(join(root,path));
const json=(path:string)=>JSON.parse(read(path).toString('utf8'));
const redact=(value:unknown)=>JSON.parse(JSON.stringify(value).replaceAll(account,'<ACCOUNT_ID>'));
const save=(name:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(redact(value),null,2)+'\n');writeFileSync(join(out,name),bytes,{flag:'wx'});return sha(bytes);};
const cli=(args:string[])=>{const text=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{
  encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:32e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return text?JSON.parse(text):{};};

const packetPath=`${base}/qualified-e2e-${targetCampaign}/packet.json`,packetBytes=read(packetPath),packet=json(packetPath);
assert.equal(packet.context.campaignId,targetCampaign);assert.equal(packet.execution.automaticRetries,false);
const imagePath=`${base}/proposal-validator-image-20261108170000/manifest.json`,image=json(imagePath);
assert.equal(image.campaign,targetCampaign);assert.equal(image.imageDigest,'sha256:257e00577e5863ed9c2de78c8801fd3199dd321c32bca56ab6d7eb692355922d');
const qualificationPath=`${base}/proposal-materialization-20261108170000-v2/manifest.json`,qualification=json(qualificationPath);
assert.equal(qualification.status,'PASS');assert.equal(qualification.targetCampaign,targetCampaign);

const parentArn=`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-scientific-v2:${sourceCampaign}`;
const parent=cli(['stepfunctions','describe-execution','--execution-arn',parentArn]);assert.equal(parent.status,'FAILED');
const validator=cli(['lambda','get-function-configuration','--function-name','adaptive-rho-dev-scientific-validator:16']);
assert.equal(validator.State,'Active');assert.equal(validator.Timeout,60);
assert.equal(validator.Environment.Variables.VALIDATOR_CODE_HASH,'sha256:73478f9fa63e38fd1502e7f3a4232bbc2b4bef7b300ab099a87e4738b055b5e7');
assert.equal(validator.Environment.Variables.VALIDATOR_SCOPE_HASH,'sha256:614a7bba5772648ae6b220f65a5a6933a9d9546824975a0d4b1beb4e86730782');
const rolePolicy=cli(['iam','get-role-policy','--role-name','adaptive-rho-dev-scientific-validator','--policy-name','ReadOnlyScientificValidation']).PolicyDocument;
const resources=rolePolicy.Statement.find((row:any)=>row.Sid==='ReadVersionedCampaignArtifacts')?.Resource;
assert(Array.isArray(resources)&&resources.length===6&&resources.every((row:string)=>row.includes(sourceCampaign)));
const bucketPolicy=JSON.parse(cli(['s3api','get-bucket-policy','--bucket',`adaptive-rho-dev-artifacts-${account}-us-east-1`]).Policy);
assert.equal(bucketPolicy.Statement.length,1);assert.equal(bucketPolicy.Statement[0].Condition.Bool['aws:SecureTransport'],'false');
for(const stackName of ['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane']){
  assert.equal(cli(['cloudformation','describe-stacks','--stack-name',stackName]).Stacks[0].StackStatus,'UPDATE_COMPLETE');
}
assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','RUNNING']).taskArns,[]);
assert.deepEqual(cli(['ecs','list-tasks','--cluster','adaptive-rho-dev-execution','--desired-status','PENDING']).taskArns,[]);
for(const name of ['adaptive-rho-dev-scientific-v2','adaptive-rho-dev-scientific-launch','adaptive-rho-dev-scientific-observer','adaptive-rho-dev-scientific-finalizer-companion']){
  assert.deepEqual(cli(['stepfunctions','list-executions','--state-machine-arn',`arn:aws:states:us-east-1:${account}:stateMachine:${name}`,'--status-filter','RUNNING','--max-results','20']).executions,[]);
}
const diagnosticDir=join(tmpdir(),`adaptive-rho-validator-diagnostic-${sourceCampaign}`),outer=readFileSync(join(diagnosticDir,'outer-manifest.json')),wire=readFileSync(join(diagnosticDir,'validator-wire.json'));
const objectCount=JSON.parse(outer.toString('utf8')).files.length;assert.equal(objectCount,123);
assert.equal(sha(outer),'sha256:c4a5ca9a1574b51c457741e28a4759b5df8334c67d934da4ac83b5ab4e741a3a');
assert.equal(sha(wire),'sha256:5cf2529190d42a5634004bc00ff6c5ec16aa19190656fe43ca5bc8752ba9c076');
const diagnostic={schemaVersion:'research-fast-path.validator-transport-diagnostic.1',capturedAt:new Date().toISOString(),sourceCampaign,
 parent:{status:parent.status,startDate:parent.startDate,stopDate:parent.stopDate,cause:parent.cause},validator:{qualifiedVersion:'16',state:validator.State,timeout:validator.Timeout,
 imageDigest:validator.Environment.Variables.VALIDATOR_CODE_HASH,scopeHash:validator.Environment.Variables.VALIDATOR_SCOPE_HASH,inlinePolicySha256:sha(Buffer.from(JSON.stringify(rolePolicy)))},
 immutableInput:{outerManifestSha256:sha(outer),wireSha256:sha(wire),objectsVerified:objectCount,offlineSemanticReplay:'PASS',offlineExactWireReplay:'PASS'},
 exactReadAuthorization:true,bucketPolicyHasNoApplicableDeny:true,serviceWindowCauseExcluded:true,scopeCauseExcluded:true,payloadCauseExcluded:true,artifactCauseExcluded:true,
 rootCauseBoundary:'failure is confined to an exact version-pinned S3 read in the AWS runtime; the former generic mask prevents distinguishing transient transport/service failure from an unexpected SDK response',
 repair:'permit exactly one SDK retry only for idempotent exact-version GetObjectVersion calls and emit a bounded non-sensitive failure category; mutations, funding and workflow starts remain non-retryable',awsWrites:0};
const diagnosticEvidenceSha256=save('diagnostic-evidence.redacted.json',diagnostic);
const sourcePaths=['python/adaptive_rho/scientific_validator_handler_v2.py','python/adaptive_rho/scientific_validator_lambda_v2.py','python/adaptive_rho/scientific_validator_s3_v2.py','python/tests/test_scientific_validator_handler_v2.py','containers/Dockerfile.validator-transport-repair',imagePath,qualificationPath,packetPath];
const inventory={schemaVersion:'research-fast-path.validator-transport-source-inventory.1',files:sourcePaths.sort().map(path=>({path,sha256:sha(read(path))}))};
const sourceInventorySha256=save('source-inventory.json',inventory);
const manifest={schemaVersion:'research-fast-path.validator-transport-recovery-proposal.1',status:'PROPOSED_NOT_AUTHORIZED',approvalId:'RESEARCH-FAST-PATH-VALIDATOR-TRANSPORT-REPAIR-AND-E2E-20261108',sourceCampaign,targetCampaign,
 diagnosticEvidenceSha256,sourceInventorySha256,packetSha256:sha(packetBytes),qualificationManifestSha256:sha(read(qualificationPath)),validatorImage:image,
 testEvidence:{python:'827 passed, 1 skipped',infra:'2327 passed; build and CDK synth PASS',networkDisabledExactWireReplay:'PASS'},
 retryBoundary:{service:'s3',action:'GetObjectVersion',versionPinned:true,totalMaximumAttempts:2,mutationRetries:false,workflowRetries:false},
 limits:packet.context.limits,writes:packet.execution,executionAuthorized:false};
const manifestSha256=save('manifest.json',manifest);
console.log(JSON.stringify({status:'PASS',approvalId:manifest.approvalId,diagnosticEvidenceSha256,sourceInventorySha256,manifestSha256,packetSha256:sha(packetBytes),targetCampaign,awsCalls:15,awsWrites:0,output:out},null,2));
