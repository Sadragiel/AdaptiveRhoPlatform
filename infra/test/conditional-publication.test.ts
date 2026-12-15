import {test} from 'node:test';import assert from 'node:assert/strict';
import {conditionalPutArguments,inspectReconciledPublicationRetry} from '../scripts/support/conditional-publication.js';
test('CLI request always contains conditional create, owner and exact checksum',()=>{
 const args=conditionalPutArguments({bucket:'bucket',key:'key',sha256:'sha256:'+'a'.repeat(64),kind:'setting'},'0'.repeat(12),'C:/folder with space/file.json');
 assert.equal(args[args.indexOf('--if-none-match')+1],'*');assert.equal(args[args.indexOf('--body')+1],'C:/folder with space/file.json');
 assert.equal(args[args.indexOf('--checksum-sha256')+1],Buffer.from('a'.repeat(64),'hex').toString('base64'));assert(args.includes('--expected-bucket-owner'));
});
const intent={at:'2026-09-17T11:45:00Z',key:'fixed-key'},failure={operation:'s3:PutObject',error:'socket hang up',writeGate:true};
const reconciled=()=>({at:'2026-09-17T11:46:00Z',intent,readOnly:true,currentObjectPresent:false,response:{Prefix:'fixed-key',IsTruncated:false,KeyCount:0}});
test('confirmed recent absence permits only a conditional bounded retry',()=>{
 assert.equal(inspectReconciledPublicationRetry(intent,reconciled(),failure,Date.parse('2026-09-17T11:47:00Z')).overwriteAuthorized,false);
});
test('denial, stale/uncertain presence or wrong key never permits retry',()=>{
 for(const patch of [{currentObjectPresent:true},{readOnly:false},{at:'2026-09-17T11:44:00Z'},{response:{Prefix:'other',IsTruncated:false,KeyCount:0}},{response:{Prefix:'fixed-key',IsTruncated:false,KeyCount:1}}]){
  assert.throws(()=>inspectReconciledPublicationRetry(intent,{...reconciled(),...patch},failure,Date.parse('2026-09-17T11:47:00Z')));
 }
 assert.throws(()=>inspectReconciledPublicationRetry(intent,reconciled(),{...failure,error:'AccessDenied'},Date.parse('2026-09-17T11:47:00Z')));
 assert.throws(()=>inspectReconciledPublicationRetry(intent,reconciled(),failure,Date.parse('2026-09-17T12:47:00Z')));
});
