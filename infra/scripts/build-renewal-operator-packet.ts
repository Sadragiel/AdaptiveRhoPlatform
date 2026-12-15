/** LOCAL ONLY. Construct one review packet from verified renewal receipts.
 * No AWS clients, credentials, funding, or invocation. Never renew the deadline. */
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync,mkdirSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseLaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import {scientificRunCostV2} from '../lib/scientific-run-cost-v2.js';
import {inspectScientificOperatorPlanV2,type ScientificOperatorPlanV2} from '../lib/scientific-operator-sequence-v2.js';
const [account,packet,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);assert(packet===undefined||packet==='observer-repair');const repair=packet==='observer-repair';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/'+(repair?'observer-repair-74484543a86f468d9a9264ac4884a266':'campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56')),source=join(dir,repair?'deployment':'deployment-recovery'),out=join(dir,'operator');
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8').replaceAll('<ACCOUNT_ID>',account));
const hash=(v:any)=>contentHash(Buffer.from(JSON.stringify(v))),now=Math.floor(Date.now()/1000);
const scope=load(join(source,'scope.json')),manifest=load(join(dir,'manifest.json'));
assert(existsSync(join(dir,repair?'APPROVAL.md':'ROLLBACK_RECOVERY_APPROVAL.md')));assert(!existsSync(join(out,'packet.redacted.json')),'packet already frozen: inspect, never regenerate');
function latest(prefix:string){const rows=readdirSync(source).filter(n=>n.startsWith(prefix)&&n.endsWith('.json')).map(n=>({n,v:load(join(source,n))}));assert(rows.length);return rows.at(-1)!;}
const templates:any={};const receipts:any={};
for(const p of ['ExecutionPlane','ControlPlane']){
 const verified=load(join(source,p+'-verified.json'));assert.equal(verified.status,'UPDATE_COMPLETE');assert.equal(verified.templateHash,scope.reviews[p].templateHash);assert.equal(verified.name,scope.reviews[p].name);
 assert(now-Date.parse(verified.at)/1000<3600,'deployment receipt stale');assert.equal(verified.runtimeInvoked,false);
 const t=load(join(source,p+'.redacted.json'));assert.equal(hash(t),verified.templateHash);templates[p]=verified.templateHash;receipts[p]=p+'-verified.json';
}
const planReceipt=load(join(dir,'publication/launch-plan-verified.json')),launch=load(join(dir,'publication/launch-plan.redacted.json'));
assert(planReceipt.verifiedByExactVersionRead);assert.equal(hash(launch),planReceipt.sha256);assert.equal(Buffer.byteLength(JSON.stringify(launch)),planReceipt.bytes);
assert.deepEqual(scope.grant.plan,{key:planReceipt.key,version:planReceipt.version_id,sha256:planReceipt.sha256,bytes:planReceipt.bytes});
assert.equal(parseLaunchPlanV2(Buffer.from(JSON.stringify(launch))).campaignId,manifest.campaign);
const c=load(join(root,'artifacts/step14b/launch-r2-b50266e9-7000-4bc6-a8ff-aa1a94a09985/candidate-budget.redacted.json'));
const image=load(join(dir,'image-publication-verified.json'));assert(image.verifiedByEcrReadback);
const validator={...c.validator,functionArn:scope.plannedVersions.validator,codeHash:image.manifestDigest,scopeHash:manifest.scopeHash,finalizer:{...c.validator.finalizer,functionArn:scope.plannedVersions.finalizer}};
const budget={envelope:c.envelope,rates:c.rates,validator,launch:scope.grant,observerAvailableMicroUsd:200000,remainingServicesMicroUsd:650000};
const fnFields=['FunctionArn','Version','CodeSha256','Runtime','Role','Handler','Timeout','MemorySize','Environment','Architectures','PackageType','VpcConfig','EphemeralStorage'];
const flowFields=['stateMachineArn','definition','roleArn','type','loggingConfiguration','tracingConfiguration'];
const select=(v:any,fields:string[])=>Object.fromEntries(fields.filter(k=>v[k]!==undefined).map(k=>[k,v[k]]));
const functions=[];
for(const kind of ['Validator','Finalizer','Observer','Dispatcher','Controller']){
 const got=latest(kind+'-readback-');assert.equal(got.v.Configuration.FunctionArn,scope.plannedVersions[kind.toLowerCase()]);assert.equal(got.v.Configuration.State,'Active');functions.push(select(got.v.Configuration,fnFields));receipts[kind]=got.n;
}
const workflows=[];
for(const [id,key]of [['ScientificV2FinalizerCompanion','companion'],['ScientificV2ObserverWorkflow','observerWorkflow'],['ScientificV2LaunchWorkflow','launch']]){
 const got=latest(id+'-readback-');assert.equal(got.v.stateMachineArn,scope.plannedVersions[key]);assert.equal(got.v.status,'ACTIVE');workflows.push(select(got.v,flowFields));receipts[id]=got.n;
}
const parent=latest('control-runtime-');assert.equal(parent.v.workflow.status,'ACTIVE');workflows.push(select(parent.v.workflow,flowFields));receipts.parent=parent.n;
const deployment={schema:'14B.operator-deployment.1',functions,templates,workflows},cost=scientificRunCostV2(budget,now);
assert.equal(cost.estimatedMicroUsd,823136);assert.equal(cost.reservedMicroUsd,973440);
const plan:ScientificOperatorPlanV2={schema:'14B.operator-plan.1',executionName:'scientific-v2-'+randomUUID().replaceAll('-',''),budget,reviewedCostEvidenceHash:hash(cost),reviewedDeploymentEvidenceHash:hash(deployment)};
const inspected=inspectScientificOperatorPlanV2(plan,now);assert.equal(plan.budget.launch.deadline,scope.deadline);
mkdirSync(out,{recursive:true});
function save(name:string,v:any){const fd=openSync(join(out,name),'wx',0o600);try{writeSync(fd,JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>'));fsyncSync(fd);}finally{closeSync(fd);}}
save('receipt-sources.json',{at:new Date().toISOString(),receipts,source:relative(root,source),awsCalls:0,separateRunApprovalRequired:true});
save('packet.redacted.json',{schema:'14B.operator-packet.1',plan,planHash:inspected.planHash,launch,cost,deployment});
console.log(JSON.stringify({directory:relative(root,out),planHash:inspected.planHash,estimatedMicroUsd:cost.estimatedMicroUsd,reservedMicroUsd:cost.reservedMicroUsd,deadlineUtc:scope.deadlineUtc,awsCalls:0,launchAuthorized:false},null,2));
