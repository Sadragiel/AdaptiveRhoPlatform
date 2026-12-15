/** Local proposals only; no credential/network or IAM mutation code. */
import assert from 'node:assert/strict';
type Manifest={campaign:string;oldCampaign?:string;settings:{file:string;key:string}[]};
export function observerRepairPermissionProposalV2(publication:any,inspection:any,old:Manifest,next:Manifest){
 assert.match(old.campaign,/^v2-[a-f0-9]{32}$/);assert.match(next.campaign,/^v2-[a-f0-9]{32}$/);
 assert.equal(next.oldCampaign,old.campaign);assert.notEqual(old.campaign,next.campaign);assert.equal(old.settings.length,7);assert.equal(next.settings.length,7);
 const files=new Set(old.settings.map(s=>s.file));assert.equal(files.size,7);assert.equal(new Set(next.settings.map(s=>s.file)).size,7);
 const replacements=new Map<string,string>();
 for(const s of old.settings){const n=next.settings.find(n=>n.file===s.file);assert(n);assert(s.key.includes('/'+old.campaign+'/'));assert(n.key.includes('/'+next.campaign+'/'));assert.match(n.key,/\/settings\/[a-f0-9]{64}$/);replacements.set(s.key,n.key);}
 const plan=(campaign:string)=>`scientific-v2/launch-plans/${campaign}/*.json`;replacements.set(plan(old.campaign),plan(next.campaign));
 const expectedActions=[['s3:GetObject','s3:GetObjectVersion'],['s3:PutObject'],['s3:ListBucket']];
 assert.equal(publication.Version,'2012-10-17');assert.equal(publication.Statement.length,3);
 const bucket='arn:aws:s3:::adaptive-rho-dev-artifacts-<ACCOUNT_ID>-us-east-1';
 const expectedKeys=[...old.settings.map(s=>s.key),plan(old.campaign)],p=structuredClone(publication);
 for(let i=0;i<3;i++){
  const s=p.Statement[i];assert.equal(s.Effect,'Allow');assert.deepEqual([s.Action].flat(),expectedActions[i]);
  assert.deepEqual(s.Condition.StringEquals,i===1?{'aws:RequestedRegion':'us-east-1','s3:if-none-match':'*'}:{'aws:RequestedRegion':'us-east-1'});
  const paths=i<2?s.Resource:s.Condition.StringLike['s3:prefix'];assert.deepEqual(paths,i<2?expectedKeys.map(k=>bucket+'/'+k):expectedKeys);
  if(i<2)s.Resource=expectedKeys.map(k=>bucket+'/'+replacements.get(k));
  else{assert.equal(s.Resource,bucket);s.Condition.StringLike['s3:prefix']=expectedKeys.map(k=>replacements.get(k));}
 }
 const q=structuredClone(inspection);assert.equal(q.Statement[0].Action,'dynamodb:GetItem');assert.equal(q.Statement[0].Effect,'Allow');
 assert.equal(q.Statement[0].Resource,'arn:aws:dynamodb:us-east-1:<ACCOUNT_ID>:table/adaptive-rho-dev-control-metadata');
 assert.deepEqual(q.Statement[0].Condition,{StringEquals:{'aws:RequestedRegion':'us-east-1'},'ForAllValues:StringEquals':{'dynamodb:LeadingKeys':['SCIENTIFIC_CAMPAIGN#'+old.campaign,'ADMISSION#'+old.campaign]},Null:{'dynamodb:LeadingKeys':'false'}});
 q.Statement[0].Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'].push('SCIENTIFIC_CAMPAIGN#'+next.campaign,'ADMISSION#'+next.campaign);
 assert.deepEqual(q.Statement.slice(1),inspection.Statement.slice(1));
 for(const doc of [p,q])assert(JSON.stringify(doc).replaceAll('<ACCOUNT_ID>','000000000000').length<=6144,'managed policy size');
 return {publication:p,inspection:q};
}
