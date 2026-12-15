import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {contentHash} from '../lib/cloud-worker-contract.js';import {verifyTechnicalE2eOperatorRegisterAdoption} from '../scripts/support/technical-e2e-operator-register-adoption.js';
const digest=(c:string)=>'sha256:'+c.repeat(64);
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'technical-e2e-register-adoption-')),relative='artifacts/pre-pilot/prior-run',base=join(root,relative),combined=join(base,'combined-journal'),operator=join(base,'operator-journal');
 mkdirSync(combined,{recursive:true});mkdirSync(operator);const raw=(value:any)=>JSON.stringify(value)+'\n',write=(path:string,value:any)=>{const bytes=raw(value);writeFileSync(path,bytes);return contentHash(Buffer.from(bytes));};
 const planHash=digest('1'),priorPacketHash=write(join(base,'packet.json'),{operator:{planHash}}),combinedOperatorIntentHash=write(join(combined,'operator-submission.intent.json'),{kind:'intent'}),
  registerIntentHash=write(join(operator,'v2-adaptive-acceptance-20260917.register.intent.json'),{kind:'intent'}),registerAckHash=write(join(operator,'v2-adaptive-acceptance-20260917.register.ack.json'),{kind:'ack'}),
  evidence={schemaVersion:'14B.technical-e2e-post-register-reconciliation.1',packetHash:priorPacketHash,operatorPlanHash:planHash,combinedOperatorIntentHash,registerIntentHash,registerAckHash,
   exactRegistrationVerified:true,parentExecutionAbsent:true,fundingCalls:0,workflowStarts:0,fargateStarts:0,readOnly:true,awsWrites:0,automaticRetries:false},
  reconciliationEvidenceHash=write(join(base,'evidence.json'),evidence),packet:any={operator:{planHash},directories:{operatorJournal:relative+'/operator-journal'},operatorAdoption:{
   mode:'completed-register-prefix-no-write-adoption',priorPacket:relative+'/packet.json',priorPacketHash,priorCombinedJournal:relative+'/combined-journal',priorOperatorJournal:relative+'/operator-journal',
   combinedOperatorIntentHash,registerIntentHash,registerAckHash,reconciliationEvidence:relative+'/evidence.json',reconciliationEvidenceHash}};
 return{root,packet,base,operator};
}
test('register adoption proves the exact immutable prefix',()=>{const f=fixture();assert.equal(verifyTechnicalE2eOperatorRegisterAdoption(f.root,f.packet).mode,'completed-register-prefix-no-write-adoption');});
for(const kind of ['ack','evidence','extra'])test('register adoption rejects '+kind,()=>{const f=fixture();
 if(kind==='ack')f.packet.operatorAdoption.registerAckHash=digest('f');
 if(kind==='evidence')f.packet.operatorAdoption.reconciliationEvidenceHash=digest('f');
 if(kind==='extra')writeFileSync(join(f.operator,'extra.json'),'{}\n');
 assert.throws(()=>verifyTechnicalE2eOperatorRegisterAdoption(f.root,f.packet));
});
