import assert from 'node:assert/strict';
import {lstatSync,readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import type {TechnicalE2eCombinedPacketV2} from '../../lib/technical-e2e-combined-v2.js';

export function verifyTechnicalE2eOperatorRegisterAdoption(root:string,packet:TechnicalE2eCombinedPacketV2){
 const a=packet.operatorAdoption;assert(a,'operator register adoption required');
 const read=(path:string)=>{const absolute=resolve(root,path);assert(absolute.startsWith(resolve(root,'artifacts/pre-pilot')+'\\'));
  const info=lstatSync(absolute);assert(info.isFile()&&!info.isSymbolicLink());const raw=readFileSync(absolute,'utf8'),value=JSON.parse(raw);assert.equal(JSON.stringify(value)+'\n',raw);return{raw,value};};
 const prior=read(a.priorPacket);assert.equal(contentHash(Buffer.from(prior.raw)),a.priorPacketHash);assert.equal(prior.value.operator.planHash,packet.operator.planHash);
 const combined=resolve(root,a.priorCombinedJournal),operator=resolve(root,a.priorOperatorJournal),hash=(path:string)=>contentHash(readFileSync(path));
 assert.equal(hash(resolve(combined,'operator-submission.intent.json')),a.combinedOperatorIntentHash);
 assert.deepEqual(readdirSync(operator).sort(),[
  'v2-adaptive-acceptance-20260917.register.ack.json',
  'v2-adaptive-acceptance-20260917.register.intent.json',
 ]);
 assert.equal(hash(resolve(operator,'v2-adaptive-acceptance-20260917.register.intent.json')),a.registerIntentHash);
 assert.equal(hash(resolve(operator,'v2-adaptive-acceptance-20260917.register.ack.json')),a.registerAckHash);
 const evidence=read(a.reconciliationEvidence);assert.equal(contentHash(Buffer.from(evidence.raw)),a.reconciliationEvidenceHash);
 assert.equal(evidence.value.schemaVersion,'14B.technical-e2e-post-register-reconciliation.1');assert.equal(evidence.value.packetHash,a.priorPacketHash);
 assert.equal(evidence.value.operatorPlanHash,packet.operator.planHash);assert.equal(evidence.value.combinedOperatorIntentHash,a.combinedOperatorIntentHash);
 assert.equal(evidence.value.registerIntentHash,a.registerIntentHash);assert.equal(evidence.value.registerAckHash,a.registerAckHash);
 assert.equal(evidence.value.exactRegistrationVerified,true);assert.equal(evidence.value.parentExecutionAbsent,true);
 assert.equal(evidence.value.fundingCalls,0);assert.equal(evidence.value.workflowStarts,0);assert.equal(evidence.value.fargateStarts,0);
 assert.equal(evidence.value.readOnly,true);assert.equal(evidence.value.awsWrites,0);assert.equal(evidence.value.automaticRetries,false);
 return a;
}
