import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
const [outRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert(outRelative&&!outRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(outRelative));
const root=resolve(__dirname,'../..'),out=resolve(root,outRelative),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);assert(!existsSync(out));mkdirSync(out,{recursive:true});
const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:16e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
for(const name of names){const arn=`arn:aws:iam::${account}:policy/${name}`,meta=cli(['iam','get-policy','--policy-arn',arn]).Policy,document=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document;writeFileSync(join(out,`${name}.before.redacted.json`),JSON.stringify(document,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n',{flag:'wx'});}
console.log(JSON.stringify({status:'PASS',policies:names.length,awsWrites:0,directory:out}));
