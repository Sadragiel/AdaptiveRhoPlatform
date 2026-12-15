import assert from 'node:assert/strict';
import {existsSync,lstatSync,readFileSync,readdirSync} from 'node:fs';
import {isAbsolute,resolve} from 'node:path';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {releaseHash} from '../../lib/adaptive-release-transaction.js';
import type {TechnicalE2eCombinedPacketV2} from '../../lib/technical-e2e-combined-v2.js';

const canonical=(path:string)=>{const info=lstatSync(path);assert(info.isFile()&&!info.isSymbolicLink()&&info.size>1&&info.size<=2048);
 const raw=readFileSync(path,'utf8'),value=JSON.parse(raw);assert.equal(JSON.stringify(value)+'\n',raw);return{raw,value};};
/** Proves the exact stopped prefix before any AWS adapter call. This function
 * is read-only and never acknowledges the old pending operator intent. */
export function verifyTechnicalE2eRoutingAdoption(root:string,packet:TechnicalE2eCombinedPacketV2){
 assert(isAbsolute(root));const a=packet.routingAdoption;assert(a&&packet.schemaVersion==='14B.technical-e2e-combined-packet.7');
 const path=(relative:string)=>{assert(!relative.includes('..')&&!relative.includes('\\')&&!relative.includes('\0'));
  const absolute=resolve(root,relative),base=resolve(root,'artifacts/pre-pilot');assert(absolute.startsWith(base+'\\'));return absolute;};
 const combined=path(a.priorCombinedJournal),operator=path(a.priorOperatorJournal),read=(name:string)=>canonical(resolve(combined,name));
 assert(lstatSync(combined).isDirectory());const freshness=read('freshness-installation.ack.json'),routing=read('routing-renewal.ack.json'),intent=read('operator-submission.intent.json');
 assert.equal(contentHash(Buffer.from(freshness.raw)),a.freshnessAckHash);assert.equal(contentHash(Buffer.from(routing.raw)),a.routingAckHash);
 assert.equal(contentHash(Buffer.from(intent.raw)),a.operatorIntentHash);
 for(const [value,step,kind] of [[freshness.value,'freshness-installation','ack'],[routing.value,'routing-renewal','ack'],[intent.value,'operator-submission','intent']] as const){
  assert.equal(value.schemaVersion,'14B.technical-e2e-combined-journal.1');assert.equal(value.packetHash,a.priorPacketHash);assert.equal(value.step,step);assert.equal(value.kind,kind);}
 assert.equal(routing.value.evidenceHash,packet.routingRenewal.afterDigest,'adopted routing ACK differs from renewed digest');
 for(const name of ['operator-submission.ack.json','result-verification.intent.json','result-verification.ack.json'])assert(!existsSync(resolve(combined,name)),`old combined journal advanced: ${name}`);
 const entries=existsSync(operator)?(assert(lstatSync(operator).isDirectory()&&!lstatSync(operator).isSymbolicLink()),readdirSync(operator).sort()):[];
 assert.deepEqual(entries,[],'old operator journal is not empty');
 const absence={schemaVersion:'14B.technical-e2e-operator-journal-absence.1',priorPacketHash:a.priorPacketHash,priorOperatorJournal:a.priorOperatorJournal,entries};
 assert.equal(releaseHash(absence),a.operatorJournalAbsenceHash);
 return {verified:true as const,evidenceHash:releaseHash({freshnessAckHash:a.freshnessAckHash,routingAckHash:a.routingAckHash,
  operatorIntentHash:a.operatorIntentHash,operatorJournalAbsenceHash:a.operatorJournalAbsenceHash}),routingDigest:routing.value.evidenceHash};
}
