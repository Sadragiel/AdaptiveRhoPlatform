/** Read-only proposal for correcting the single omitted deterministic
 * campaign envelopeHash after funded-window renewal. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {closeSync,fsyncSync,mkdirSync,openSync,writeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {unmarshall} from '@aws-sdk/util-dynamodb';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {createCampaignV2} from '../lib/scientific-campaign-v2.js';
const root=resolve(__dirname,'../..'),account=process.env.RESEARCH_FAST_PATH_ACCOUNT??'';assert.match(account,/^[0-9]{12}$/);
const campaign='v2-adaptive-e2e-20261109150000',table='adaptive-rho-dev-control-metadata';
const cli=(args:string[])=>JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));
const result=cli(['dynamodb','get-item','--table-name',table,'--key',JSON.stringify({pk:{S:`SCIENTIFIC_CAMPAIGN#${campaign}`},sk:{S:'STATE'}}),'--consistent-read']),before=unmarshall(result.Item);
assert.equal(before.version,'14B.campaign-store.2');assert.equal(contentHash(Buffer.from(before.canonical)),before.digest);
const document=JSON.parse(before.canonical),r=document.registration,state=document.state;assert.equal(r.campaignId,campaign);assert.equal(state.cancelled,false);assert.deepEqual(state.attempts,[]);
const recomputed=createCampaignV2(r.campaignId,r.envelope,r.rates,r.registeredAt,r.deadline);assert.equal(recomputed.reservedMicroUsd,state.reservedMicroUsd);assert.notEqual(recomputed.envelopeHash,state.envelopeHash);
const afterDocument=structuredClone(document);afterDocument.state.envelopeHash=recomputed.envelopeHash;const canonical=JSON.stringify(afterDocument),after={...before,canonical,digest:contentHash(Buffer.from(canonical)),revision:before.revision+1};
const proposal={schemaVersion:'research-fast-path.campaign-envelope-repair.1',approvalId:'RESEARCH-FAST-PATH-CAMPAIGN-ENVELOPE-HASH-RECOVERY-20261110',campaign,createdAt:new Date().toISOString(),before,after,changedPaths:['state.envelopeHash','campaign.digest','campaign.revision'],invariants:{registrationUnchanged:true,deadlineUnchanged:true,reservationUnchanged:true,attemptsRemainEmpty:true,grantsUnchanged:true,routingUnchanged:true,monthlyLedgerWrites:0},limits:{dynamoDbWrites:1,dynamoDbItems:1,operatorMutationsAfterRepair:1,workflowStartsAfterRepair:1}};
const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z'),out=join(root,'artifacts/research-fast-path/20261009-simplified-path',`campaign-envelope-repair-${stamp}`);mkdirSync(out,{recursive:false});
const raw=JSON.stringify(proposal,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n',fd=openSync(join(out,'proposal.json'),'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
console.log(JSON.stringify({status:'PREPARED',directory:relative(root,out).replaceAll('\\','/'),approvalId:proposal.approvalId,proposalHash:contentHash(Buffer.from(raw)),oldEnvelopeHash:state.envelopeHash,newEnvelopeHash:recomputed.envelopeHash,oldDigest:before.digest,newDigest:after.digest},null,2));
