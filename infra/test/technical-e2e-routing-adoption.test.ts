import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {contentHash} from '../lib/cloud-worker-contract.js';import {releaseHash} from '../lib/adaptive-release-transaction.js';
import {verifyTechnicalE2eRoutingAdoption} from '../scripts/support/technical-e2e-routing-adoption.js';

const digest=(c:string)=>'sha256:'+c.repeat(64),priorPacketHash=digest('a'),after=digest('b');
function fixture(){const root=mkdtempSync(join(tmpdir(),'technical-e2e-routing-adoption-')),relative='artifacts/pre-pilot/prior-run',combined=join(root,relative,'combined-journal'),operator=join(root,relative,'operator-journal');
 mkdirSync(combined,{recursive:true});mkdirSync(operator);const write=(name:string,value:any)=>{const raw=JSON.stringify(value)+'\n';writeFileSync(join(combined,name),raw);return contentHash(Buffer.from(raw));},
  record=(step:string,kind:string,evidenceHash?:string)=>({schemaVersion:'14B.technical-e2e-combined-journal.1',packetHash:priorPacketHash,step,kind,at:100,...(evidenceHash?{evidenceHash}:{})}),
  freshnessAckHash=write('freshness-installation.ack.json',record('freshness-installation','ack',digest('c'))),routingAckHash=write('routing-renewal.ack.json',record('routing-renewal','ack',after)),
  operatorIntentHash=write('operator-submission.intent.json',record('operator-submission','intent')),
  operatorJournalAbsenceHash=releaseHash({schemaVersion:'14B.technical-e2e-operator-journal-absence.1',priorPacketHash,priorOperatorJournal:relative+'/operator-journal',entries:[]}),
  packet:any={schemaVersion:'14B.technical-e2e-combined-packet.7',routingRenewal:{beforeDigest:digest('d'),afterDigest:after},routingAdoption:{mode:'completed-routing-no-write-adoption',priorPacketHash,
   priorCombinedJournal:relative+'/combined-journal',priorOperatorJournal:relative+'/operator-journal',freshnessAckHash,routingAckHash,operatorIntentHash,operatorJournalAbsenceHash}};
 return{root,combined,operator,packet};}

test('routing adoption proves exact ACK prefix and empty operator journal without mutation',()=>{
 const f=fixture(),result=verifyTechnicalE2eRoutingAdoption(f.root,f.packet);assert.equal(result.verified,true);assert.equal(result.routingDigest,after);
});
for(const kind of ['ack-hash','digest','operator-file','operator-ack','packet'])test('routing adoption rejects '+kind,()=>{const f=fixture();
 if(kind==='ack-hash')f.packet.routingAdoption.routingAckHash=digest('e');
 if(kind==='digest')f.packet.routingRenewal.afterDigest=digest('e');
 if(kind==='operator-file')writeFileSync(join(f.operator,'mutation.json'),'{}\n');
 if(kind==='operator-ack')writeFileSync(join(f.combined,'operator-submission.ack.json'),'{}\n');
 if(kind==='packet')f.packet.routingAdoption.priorPacketHash=digest('e');
 assert.throws(()=>verifyTechnicalE2eRoutingAdoption(f.root,f.packet));
});
