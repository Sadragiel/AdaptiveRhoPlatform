/** Locally acknowledge an exact read-only-confirmed parent start. No AWS calls. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openSync,readFileSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {ScientificOperatorFileJournalV2} from './support/scientific-operator-journal-v2.js';

const root=resolve(__dirname,'../..'),[arg='',reconciliationName='',approvedHash='']=process.argv.slice(2);
assert.match(reconciliationName,/^reconciliation-[0-9a-f-]+\.json$/);assert.match(approvedHash,/^sha256:[0-9a-f]{64}$/);
const directory=resolve(root,arg),rel=relative(join(root,'artifacts/step14b'),directory);assert(rel&&!rel.startsWith('..')&&!rel.includes(':'));
const bytes=readFileSync(join(directory,reconciliationName));assert.equal('sha256:'+createHash('sha256').update(bytes).digest('hex'),approvedHash);
const reconciliation=JSON.parse(bytes.toString('utf8'));
const packet=JSON.parse(readFileSync(join(directory,'packet.redacted.json'),'utf8'));
const campaign=packet?.plan?.budget?.launch?.campaignId,planHash=packet?.planHash;
assert.match(campaign,/^v2-adaptive-e2e-[0-9]{14}$/);assert.match(planHash,/^sha256:[0-9a-f]{64}$/);
assert.equal(reconciliation.planHash,planHash);assert.deepEqual(reconciliation.confirmed,['register','fund-validator-observer','fund-launch','start-parent']);
assert.equal(reconciliation.pendingIntent,'start-parent');assert.equal(reconciliation.journalModified,false);assert.equal(reconciliation.mutationsAuthorized,false);
async function main(){
 const journal=new ScientificOperatorFileJournalV2(join(directory,'journal'),campaign,planHash);
 assert.equal(await journal.status('start-parent'),'pending');const adoptedAt=Math.floor(Date.now()/1000);await journal.acknowledge('start-parent',adoptedAt);
 assert.equal(await journal.status('start-parent'),'verified');
 const evidence={schemaVersion:'research-fast-path.step5-start-parent-adoption.1',campaign,planHash,reconciliationHash:approvedHash,phase:'start-parent',adoptedAt,awsCalls:0,awsWrites:0,workflowStartRepeated:false};
 const path=join(directory,'start-parent-adoption.json'),fd=openSync(path,'wx',0o600);try{writeSync(fd,JSON.stringify(evidence,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
 console.log(JSON.stringify({status:'PASS_START_PARENT_NO_WRITE_ADOPTION',...evidence}));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
