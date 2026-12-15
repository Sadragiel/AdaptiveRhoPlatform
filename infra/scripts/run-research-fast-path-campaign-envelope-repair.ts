/** One-action durable application/readback of an approved one-item campaign
 * envelope-hash correction. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {closeSync,existsSync,fsyncSync,openSync,readFileSync,writeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {marshall,unmarshall} from '@aws-sdk/util-dynamodb';
import {contentHash} from '../lib/cloud-worker-contract.js';
const [action,relative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);assert(['apply','verify'].includes(action));assert(relative&&!relative.includes('..')&&!/^[\\/]|^[A-Za-z]:/.test(relative));
const root=resolve(__dirname,'../..'),directory=join(root,relative),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'',approved=process.env.RESEARCH_FAST_PATH_CAMPAIGN_ENVELOPE_PROPOSAL_HASH??'';assert.match(account,/^[0-9]{12}$/);
const proposalRaw=readFileSync(join(directory,'proposal.json'),'utf8'),proposal=JSON.parse(proposalRaw.replaceAll('<ACCOUNT_ID>',account));assert.equal(contentHash(Buffer.from(proposalRaw)),approved);
const table='adaptive-rho-dev-control-metadata',cli=(args:string[])=>{const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return raw?JSON.parse(raw):{};};
const live=()=>unmarshall(cli(['dynamodb','get-item','--table-name',table,'--key',JSON.stringify(marshall({pk:proposal.before.pk,sk:proposal.before.sk})),'--consistent-read']).Item);
const save=(name:string,value:unknown)=>{const path=join(directory,name);assert(!existsSync(path));const fd=openSync(path,'wx',0o600);try{writeSync(fd,JSON.stringify(value,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n');fsyncSync(fd);}finally{closeSync(fd);}};
if(action==='apply'){
 assert.deepEqual(live(),proposal.before);save('intent.json',{schemaVersion:'research-fast-path.campaign-envelope-repair-intent.1',proposalHash:approved,at:new Date().toISOString(),operation:'dynamodb:PutItem'});
 cli(['dynamodb','put-item','--table-name',table,'--item',JSON.stringify(marshall(proposal.after)),'--condition-expression','#revision = :revision AND digest = :digest AND canonical = :canonical','--expression-attribute-names',JSON.stringify({'#revision':'revision'}),'--expression-attribute-values',JSON.stringify(marshall({':revision':proposal.before.revision,':digest':proposal.before.digest,':canonical':proposal.before.canonical}))]);console.log(JSON.stringify({status:'APPLY_SENT'}));
}else{assert.deepEqual(live(),proposal.after);save('completion.json',{schemaVersion:'research-fast-path.campaign-envelope-repair-completion.1',proposalHash:approved,completedAt:new Date().toISOString(),afterDigest:proposal.after.digest});console.log(JSON.stringify({status:'VERIFIED',afterDigest:proposal.after.digest}));}
