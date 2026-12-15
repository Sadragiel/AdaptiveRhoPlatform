/** Focused read-only diagnosis of a simulator implicitDeny. No IAM writes. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';
import {readFileSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {resolve,join} from 'node:path';import {randomUUID} from 'node:crypto';
const [account,mode,...extra]=process.argv.slice(2);assert.match(account??'',/^\d{12}$/);assert.equal(extra.length,0);assert(mode===undefined||['verify-renewed','observer-repair','verify-observer-repair'].includes(mode));const repair=mode?.includes('observer-repair');
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/'+(repair?'observer-repair-74484543a86f468d9a9264ac4884a266':'campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56')+'/operator'),run=randomUUID();
const scrub=(v:any)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');let operation='local';
function save(name:string,v:any){const f=openSync(join(dir,name),'wx',0o600);try{writeSync(f,scrub(v));fsyncSync(f);}finally{closeSync(f);}}
function cli(a:string[]){operation=a.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...a,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',timeout:30000,maxBuffer:16e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 const id=cli(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const role='AdaptiveRhoPlatformDeploymentRole',arn=`arn:aws:iam::${account}:policy/AdaptiveRhoScientificCampaignOperatorDev`;
 const attached=cli(['iam','list-attached-role-policies','--role-name',role]);assert(attached.AttachedPolicies.some((p:any)=>p.PolicyArn===arn));
 const metadata=cli(['iam','get-policy','--policy-arn',arn]),version=cli(['iam','get-policy-version','--policy-arn',arn,'--version-id',metadata.Policy.DefaultVersionId]);
 const expected=JSON.parse(readFileSync(join(root,mode==='verify-observer-repair'?'docs/aws/step14b-observer-repair-operator-policy.proposed.json':mode==='verify-renewed'?'docs/aws/step14b-campaign-renewal-operator-policy.proposed.json':'docs/aws/step14b-scientific-campaign-operator-policy.json'),'utf8').replaceAll('<ACCOUNT_ID>',account));
 if(mode==='verify-renewed'||mode==='verify-observer-repair')assert.deepEqual(version.PolicyVersion.Document,expected,'active renewed policy differs from approved proposal');
 save('policy-scope-'+run+'.json',{at:new Date().toISOString(),attached,metadata,version,matchesPreviousMirror:JSON.stringify(version.PolicyVersion.Document)===JSON.stringify(expected),readOnly:true});
 const results:any[]=[];
 for(const campaign of repair?['v2-10cccdf1c1d745549aefe8e6aacc9d56','v2-74484543a86f468d9a9264ac4884a266']:['v2-2052a968de7945709eff79a559fd1fe0','v2-10cccdf1c1d745549aefe8e6aacc9d56']){
  const context=[{ContextKeyName:'aws:RequestedRegion',ContextKeyValues:['us-east-1'],ContextKeyType:'string'},{ContextKeyName:'aws:CurrentTime',ContextKeyValues:[new Date().toISOString()],ContextKeyType:'date'},{ContextKeyName:'dynamodb:LeadingKeys',ContextKeyValues:['SCIENTIFIC_CAMPAIGN#'+campaign],ContextKeyType:'stringList'}];
  const result=cli(['iam','simulate-principal-policy','--policy-source-arn',`arn:aws:iam::${account}:role/${role}`,'--action-names','dynamodb:GetItem','dynamodb:PutItem','dynamodb:ConditionCheckItem','--resource-arns',`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`,'--context-entries',JSON.stringify(context)]);
  results.push({campaign,result});save('simulation-'+campaign+'-'+run+'.json',{at:new Date().toISOString(),campaign,context,result});
 }
 save('scope-diagnosis-'+run+'.json',{at:new Date().toISOString(),policyArn:arn,readOnly:true,results});
 console.log(scrub({policyVersion:metadata.Policy.DefaultVersionId,results:results.map(x=>({campaign:x.campaign,decisions:x.result.EvaluationResults.map((e:any)=>({action:e.EvalActionName,decision:e.EvalDecision,matched:e.MatchedStatements}))}))}));
}catch(e:any){const failure={at:new Date().toISOString(),operation,error:e?.stderr?.toString()||e.message,stopped:true};save('STOPPED-scope-'+run+'.json',failure);console.error(scrub(failure));process.exitCode=1;}
