/** Exact read-only snapshot of the four managed policies consumed by the
 * qualified campaign builder. No simulation and no IAM mutation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

const [outRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
assert(outRelative&&!outRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(outRelative));
const root=resolve(__dirname,'../..'),out=resolve(root,outRelative),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);assert(!existsSync(out));mkdirSync(out,{recursive:true});
const profile=process.env.RESEARCH_FAST_PATH_PROFILE??'adaptive-rho-deploy',region='us-east-1',names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,'--profile',profile,'--region',region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:16e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const sha=(body:Uint8Array)=>'sha256:'+createHash('sha256').update(body).digest('hex'),policies:any[]=[];
for(const name of names){const arn=`arn:aws:iam::${account}:policy/${name}`,metadata=cli(['iam','get-policy','--policy-arn',arn]).Policy,version=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',metadata.DefaultVersionId]).PolicyVersion,document=typeof version.Document==='string'?JSON.parse(decodeURIComponent(version.Document)):version.Document,body=Buffer.from(JSON.stringify(document,null,2)+'\n');
 writeFileSync(join(out,`${name}.before.redacted.json`),body,{flag:'wx'});policies.push({name,arn:'arn:aws:iam::<ACCOUNT_ID>:policy/'+name,defaultVersionId:metadata.DefaultVersionId,sha256:sha(body),nonWhitespaceCharacters:JSON.stringify(document).replace(/\s/g,'').length});}
const manifest={schemaVersion:'research-fast-path.managed-policy-baseline.1',account:'<ACCOUNT_ID>',region,policies,awsCalls:names.length*2,awsWrites:0,readAt:new Date().toISOString()},body=Buffer.from(JSON.stringify(manifest,null,2)+'\n');writeFileSync(join(out,'manifest.json'),body,{flag:'wx'});
console.log(JSON.stringify({status:'PASS',output:out,manifestSha256:sha(body),policies,awsCalls:names.length*2,awsWrites:0},null,2));
