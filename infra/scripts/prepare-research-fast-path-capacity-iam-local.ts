/** Read-only IAM inspection plus a redacted exact before/after proposal.
 * Never creates/deletes policy versions or changes a role. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';
assert.match(account,/^\d{12}$/);
const region='us-east-1',name='AdaptiveRhoScientificCampaignOperatorDev';
const arn=`arn:aws:iam::${account}:policy/${name}`;
const out=join(root,'artifacts/research-fast-path/20261009-simplified-path/step4-orphan-capacity-iam-proposal-20261011');
const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region',region,'--output','json','--no-cli-pager'],
 {encoding:'utf8',timeout:30000,maxBuffer:8e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const sha=(v:string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const canonical=(v:unknown)=>JSON.stringify(v,null,2)+'\n';
const policy=cli(['iam','get-policy','--policy-arn',arn]).Policy;
assert.equal(policy.DefaultVersionId,'v8');assert.equal(policy.AttachmentCount,1);
const versions=cli(['iam','list-policy-versions','--policy-arn',arn]).Versions;
assert.equal(versions.length,5);assert.equal(versions.filter((v:any)=>v.IsDefaultVersion).length,1);
const nonDefault=versions.filter((v:any)=>!v.IsDefaultVersion).sort((a:any,b:any)=>Date.parse(a.CreateDate)-Date.parse(b.CreateDate));
assert.equal(nonDefault[0].VersionId,'v4');
const before=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id','v8']).PolicyVersion.Document;
const after=structuredClone(before),fence=after.Statement.find((s:any)=>s.Sid==='CheckExactCampaignTransactionFences');
assert(fence);assert.equal(fence.Action,'dynamodb:ConditionCheckItem');
const old='SCIENTIFIC_CAMPAIGN#v2-adaptive-acceptance-20260917';
assert(!fence.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'].includes(old));
fence.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'].push(old);
after.Statement.push({Sid:'RepairExactOrphanGlobalCapacityBeforeWindowCloses',Effect:'Allow',Action:'dynamodb:UpdateItem',
 Resource:`arn:aws:dynamodb:${region}:${account}:table/adaptive-rho-dev-control-metadata`,Condition:{
  StringEquals:{'aws:RequestedRegion':region},'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':['EXECUTION_GLOBAL']},
  Null:{'dynamodb:LeadingKeys':'false'},DateLessThan:{'aws:CurrentTime':'2026-11-09T23:59:59Z'}}});
assert.equal(after.Statement.length,before.Statement.length+1);
for(const statement of before.Statement){const next=after.Statement.find((s:any)=>s.Sid===statement.Sid);assert(next);
 if(statement.Sid==='CheckExactCampaignTransactionFences')continue;assert.deepEqual(next,statement);}
const compact=JSON.stringify(after).replace(/\s/g,'');assert(compact.length<=6144);
const scrub=(v:unknown)=>canonical(v).replaceAll(account,'<ACCOUNT_ID>');
mkdirSync(out,{recursive:false});
const beforeRaw=scrub(before),afterRaw=scrub(after);
writeFileSync(join(out,'policy-before-v8.redacted.json'),beforeRaw,{flag:'wx'});
writeFileSync(join(out,'policy-after-v9.redacted.json'),afterRaw,{flag:'wx'});
const evidence={schemaVersion:'research-fast-path.capacity-iam-proposal.1',policy:name,policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,
 defaultBefore:'v8',versionsBefore:versions.map((v:any)=>({id:v.VersionId,default:v.IsDefaultVersion,created:v.CreateDate})),
 deleteOnly:'v4',createAsDefault:'v9',changes:[`add ${old} to CheckExactCampaignTransactionFences LeadingKeys`,
  'add exact UpdateItem permission only for EXECUTION_GLOBAL with region and date bounds'],
 beforeSha256:sha(beforeRaw),afterSha256:sha(afterRaw),nonWhitespaceCharacters:compact.length,
 maximumIamWrites:2,awsWrites:0};
writeFileSync(join(out,'proposal.json'),canonical(evidence),{flag:'wx'});
console.log(JSON.stringify({...evidence,directory:out},null,2));
