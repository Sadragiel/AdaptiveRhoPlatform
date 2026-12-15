/** Group B1: exact-key existence inspection only. Sequential; stop on ANY error.
 * No funding, scans, role fallback, or full grant/token payload output. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
const account=process.argv[2],root=resolve(__dirname,'../..');
assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const campaign='v2-2052a968de7945709eff79a559fd1fe0';
const directory=join(root,'artifacts/step14b/launch-b1-grants-'+randomUUID());
mkdirSync(directory);let operation='local',key:unknown;
const redact=(v:unknown)=>JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>');
const save=(name:string,v:unknown)=>writeFileSync(join(directory,name),redact(v),{flag:'wx'});
function read(args:string[]){operation=args.slice(0,2).join(':');const output=execFileSync('aws',[
 ...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],
 {encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return output.trim()?JSON.parse(output):{};}
try{
 console.log(JSON.stringify({directory,readOnly:true}));
 const id=read(['sts','get-caller-identity']);assert.equal(id.Account,account);assert.match(id.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
 const results=[];
 for(const [partition,sort]of [['SCIENTIFIC_CAMPAIGN','STATE'],['SCIENTIFIC_CAMPAIGN','VALIDATOR_GRANT'],
  ['SCIENTIFIC_VALIDATOR_GRANT','VALIDATOR_GRANT'],['SCIENTIFIC_OBSERVER_GRANT','OBSERVER_GRANT'],['SCIENTIFIC_LAUNCH_GRANT','LAUNCH_GRANT']]){
  key={pk:{S:`${partition}#${campaign}`},sk:{S:sort}};
  const r=read(['dynamodb','get-item','--table-name','adaptive-rho-dev-control-metadata','--key',JSON.stringify(key),
   '--consistent-read','--projection-expression','pk,sk']);
  const result={partition,sort,present:!!r.Item};results.push(result);save(`${partition}-${sort}.json`,result);console.log(JSON.stringify(result));
 }
 save('complete.json',{completedAt:new Date().toISOString(),results,readOnly:true,requiresReconciliation:results.some(x=>x.present)});
}catch(e:any){const failure={operation,key,error:e?.stderr?.toString()||e.message,stopped:true,readOnly:true};
 save('STOPPED.json',failure);console.error(redact(failure));process.exitCode=1;}
