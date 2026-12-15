/** Read-only AWS schema validation; never deploys or executes. */
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {finalizerCompanionDefinitionV2} from '../lib/scientific-finalizer-companion-v2.js';
function cli(a:string[]){return JSON.parse(execFileSync('aws',[...a,'--profile','adaptive-rho-deploy','--region','us-east-1','--no-cli-pager','--output','json'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'},timeout:30000}));}
try{
 const id=cli(['sts','get-caller-identity']);
 const p=JSON.parse(readFileSync('../docs/aws/step14b-finalizer-deployment-proposal.json','utf8'));
 const definition=finalizerCompanionDefinitionV2({campaignId:p.campaign_id,configurationHash:p.configuration_hash,functionArn:`arn:aws:lambda:us-east-1:${id.Account}:function:adaptive-rho-dev-scientific-finalizer:2`});
 const dir=mkdtempSync(join(tmpdir(),'arp-asl-')),file=join(dir,'definition.json');
 try{writeFileSync(file,JSON.stringify(definition),{flag:'wx'});
 console.log(JSON.stringify(cli(['stepfunctions','validate-state-machine-definition','--type','STANDARD','--severity','WARNING','--definition','file://'+file])));
 }finally{unlinkSync(file);rmdirSync(dir);}
}catch(e:any){console.error(e?.stderr?.toString()||e?.message);process.exitCode=1;}
