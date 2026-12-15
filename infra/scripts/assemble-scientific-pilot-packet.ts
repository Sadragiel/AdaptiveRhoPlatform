/** Assemble the commissioned operator packet from saved receipts or scoped
 * AWS readback. Only the local packet file is written. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {assemblePilotReceiptPacketV2,type PilotReceiptPacketInputV2} from '../lib/scientific-pilot-receipt-packet-v2.js';

import {captureScientificPilotPacketV2,type PilotReceiptReadbackInput} from './support/scientific-pilot-receipt-readback.js';
import {createAdaptiveReleaseAwsSession} from './support/adaptive-release-aws-session.js';

const root=resolve(__dirname,'../..');
const [account,receiptPath,quotePath,outputDirectory,mode,...extra]=process.argv.slice(2);
assert(account&&receiptPath&&quotePath&&outputDirectory&&extra.length===0&&(mode===undefined||mode==='--capture'),
 'usage: assemble-scientific-pilot-packet <account> <receipt.json> <frozen-quote.json> <operator-directory> [--capture]');
assert.match(account,/^[0-9]{12}$/);
const operatorRoot=join(root,'artifacts/step14b'),directory=resolve(root,outputDirectory);
const scoped=relative(operatorRoot,directory);
assert(scoped&&!scoped.startsWith('..')&&!scoped.includes(':'),'operator directory must be under artifacts/step14b');
async function main(){
 const evidence=JSON.parse(readFileSync(receiptPath,'utf8').replaceAll('<ACCOUNT_ID>',account));
 assert.equal(evidence.release.oldPlan.account,account);
 const input={...evidence,release:{...evidence.release,
  commissioning:{...evidence.release.commissioning,quoteBytes:readFileSync(quotePath)}}};
 let awsCalls=0;
 const clock=()=>Math.floor(Date.now()/1000);
 const session=mode==='--capture'?createAdaptiveReleaseAwsSession({account,allowMutations:false,maximumCalls:125}):undefined;
 const packet=session?await captureScientificPilotPacketV2(input as PilotReceiptReadbackInput,async(op,params)=>{
  awsCalls++;return session(op,params);
 },clock):assemblePilotReceiptPacketV2(input as PilotReceiptPacketInputV2);
 writeFileSync(join(directory,'packet.redacted.json'),JSON.stringify(packet,null,2).replaceAll(account,'<ACCOUNT_ID>')+'\n',
  {flag:'wx',flush:true});
 console.log(JSON.stringify({planHash:packet.planHash,configurationHash:packet.launch.configurationHash,
  reservedMicroUsd:packet.cost.durableReservationMicroUsd,launchAuthorized:false,awsCalls}));
}
main().catch(error=>{
 const message=error instanceof Error ? error.message.split('\n')[0] : 'local pilot assembly failed';
 console.error(message.replaceAll(account,'<ACCOUNT_ID>'));
 process.exitCode=1;
});
