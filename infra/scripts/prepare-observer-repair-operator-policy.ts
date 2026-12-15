/** LOCAL proposal only, bound to the completed deployment's frozen deadline.
 * No IAM writes or funding/start authority. Refuses a different live baseline. */
import assert from 'node:assert/strict';import {readFileSync,writeFileSync,readdirSync} from 'node:fs';import {resolve,join} from 'node:path';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266');
assert.equal(process.argv.length,2);const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'));
const scope=read(join(dir,'deployment/scope.json')),manifest=read(join(dir,'manifest.json'));
for(const plane of ['ExecutionPlane','ControlPlane']){const r=read(join(dir,'deployment',plane+'-verified.json'));assert.equal(r.templateHash,scope.reviews[plane].templateHash);assert.equal(r.status,'UPDATE_COMPLETE');}
const captures=readdirSync(join(dir,'operator')).filter(n=>n.startsWith('policy-scope-')).map(n=>read(join(dir,'operator',n))).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));assert(captures.length);
const active=captures[0].version.PolicyVersion.Document,mirror=read(join(root,'docs/aws/step14b-scientific-campaign-operator-policy.json'));assert.deepEqual(active,mirror,'operator policy drift');
assert(Date.now()-Date.parse(captures[0].at)<1800000);assert.equal(captures[0].metadata.Policy.DefaultVersionId,'v2');
const oldCutoffs=active.Statement.filter((s:any)=>s.Condition?.DateLessThan).map((s:any)=>s.Condition.DateLessThan['aws:CurrentTime']);assert.equal(oldCutoffs.length,3);assert.equal(new Set(oldCutoffs).size,1);
const cutoff=new Date((scope.deadline-7200)*1000).toISOString().replace('.000Z','Z');assert(Date.parse(cutoff)>Date.now());assert.equal(cutoff.slice(0,7),'2026-09');
const proposed=JSON.parse(JSON.stringify(active).replaceAll(manifest.oldCampaign,manifest.campaign).replaceAll(oldCutoffs[0],cutoff));
for(let i=0;i<active.Statement.length;i++){assert.deepEqual(proposed.Statement[i].Action,active.Statement[i].Action);assert.deepEqual(proposed.Statement[i].Resource,active.Statement[i].Resource);}
assert.deepEqual(proposed.Statement.at(-1),active.Statement.at(-1));assert(!JSON.stringify(proposed).includes('v2-*'));
const count=JSON.stringify(proposed).replaceAll('<ACCOUNT_ID>','000000000000').length;assert(count<6144);
const path=join(root,'docs/aws/step14b-observer-repair-operator-policy.proposed.json');writeFileSync(path,JSON.stringify(proposed,null,2)+'\n',{flag:'wx'});
writeFileSync(join(dir,'operator/operator-policy-proposal.json'),JSON.stringify({at:new Date().toISOString(),oldCampaign:manifest.oldCampaign,newCampaign:manifest.campaign,sourceDefaultVersion:'v2',cutoff,deadline:scope.deadline,characters:count,onlyCampaignAndCutoffChanged:true,applied:false,launchAuthorized:false},null,2),{flag:'wx'});
console.log(JSON.stringify({proposed:true,cutoff,characters:count,applied:false}));
