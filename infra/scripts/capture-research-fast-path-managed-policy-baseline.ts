/** Read-only capture of the four existing campaign-scoped managed policies.
 * The redacted documents are immutable inputs to the next local qualification. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';

const [outRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
assert(outRelative&&!outRelative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(outRelative));
const root=resolve(__dirname,'../..'),out=resolve(root,outRelative);assert(out.startsWith(root+sep));assert(!existsSync(out));mkdirSync(out,{recursive:true});
const account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);
const cli=(args:string[])=>{const text=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:16e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return text?JSON.parse(text):{};};
const identity=cli(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const names=['AdaptiveRhoScientificCampaignOperatorDev','AdaptiveRhoPlatformCampaignRenewalReadOnly','AdaptiveRhoPlatformCampaignRenewalPublication','AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const sha=(bytes:Buffer|string)=>'sha256:'+createHash('sha256').update(bytes).digest('hex'),documents:Record<string,string>={};
for(const name of names){const arn=`arn:aws:iam::${account}:policy/${name}`,policy=cli(['iam','get-policy','--policy-arn',arn]).Policy;assert(policy&&policy.DefaultVersionId);
 const document=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',policy.DefaultVersionId]).PolicyVersion.Document;
 const redacted=JSON.parse(JSON.stringify(document).replaceAll(account,'<ACCOUNT_ID>')),body=JSON.stringify(redacted,null,2)+'\n',file=`${name}.before.redacted.json`;
 writeFileSync(join(out,file),body,{flag:'wx'});documents[name]=sha(body);
}
const manifest={schemaVersion:'research-fast-path.managed-policy-baseline.1',account:'<ACCOUNT_ID>',capturedAt:new Date().toISOString(),documents,awsWrites:0};
writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'PASS',directory:out,manifestSha256:sha(readFileSync(join(out,'manifest.json'))),documents,awsWrites:0},null,2));
