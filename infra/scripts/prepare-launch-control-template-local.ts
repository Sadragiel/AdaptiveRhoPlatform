/** Offline surgical ControlPlane patch, preserving CloudFormation intrinsics. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {patchLaunchParentDefinitionV2} from '../lib/scientific-launch-template-v2.js';
const root=resolve(__dirname,'../..'),account=process.argv[2];assert.equal(process.argv.length,3);assert.match(account,/^[0-9]{12}$/);
const inventory=join(root,'artifacts/step14b/launch-group-a-inventory-bd4f9ac6-eeba-4a6b-918c-2e8c453a72a1');
const read=(name:string)=>JSON.parse(readFileSync(join(inventory,name),'utf8').replaceAll('<ACCOUNT_ID>',account));
const baseline=read('ControlPlane-template.redacted.json'),summary=read('ControlPlane-summary.redacted.json');
assert.equal(contentHash(Buffer.from(JSON.stringify(baseline))),summary.templateHash);
const workflow='ScientificV2Workflow80641A01',policy='ScientificV2RoleDefaultPolicy9858D04E';
const original=baseline.Resources[workflow].Properties.DefinitionString;
assert.deepEqual(Object.keys(original),['Fn::Join']);assert.equal(original['Fn::Join'][0],'');
const values:unknown[]=[];const marker=(i:number)=>`__ARP_INTRINSIC_${i}__`;
const symbolic=original['Fn::Join'][1].map((v:any)=>{if(typeof v==='string'){assert(!v.includes('__ARP_INTRINSIC_'));return v;}values.push(v);return marker(values.length-1);}).join('');
const before=JSON.parse(symbolic),dispatcher=`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-dispatcher:2`;
const patch=patchLaunchParentDefinitionV2(before,contentHash(Buffer.from(JSON.stringify(before))),dispatcher);
for(const name of Object.keys(before.States))if(!name.startsWith('Dispatch'))assert.deepEqual(patch.definition.States[name],before.States[name]);
const encoded=JSON.stringify(patch.definition),parts:any[]=[];let start=0;
for(const match of encoded.matchAll(/__ARP_INTRINSIC_([0-9]+)__/g)){
 const index=Number(match[1]);assert(index<values.length);parts.push(encoded.slice(start,match.index));parts.push(structuredClone(values[index]));start=match.index!+match[0].length;
}
parts.push(encoded.slice(start));
const retained=parts.filter(p=>typeof p!=='string');assert.equal(retained.length,8);
retained.forEach(v=>assert.deepEqual(v,{'Fn::GetAtt':['ScientificV2GateBCAB9F22','Arn']}));
// Resolve symbols a second way and compare exact semantics after reconstruction.
const reconstructed=JSON.parse(parts.map(p=>typeof p==='string'?p:'TEST_GATE_ARN').join(''));
const expected=JSON.parse(encoded.replace(/__ARP_INTRINSIC_[0-9]+__/g,'TEST_GATE_ARN'));assert.deepEqual(reconstructed,expected);
const next=structuredClone(baseline);next.Resources[workflow].Properties.DefinitionString={'Fn::Join':['',parts]};
const statements=next.Resources[policy].Properties.PolicyDocument.Statement;
assert(Array.isArray(statements));assert(!JSON.stringify(statements).includes(dispatcher));
statements.push(...patch.parentRoleAddition.Statement);
const modified=Object.keys(baseline.Resources).filter(k=>JSON.stringify(baseline.Resources[k])!==JSON.stringify(next.Resources[k]));
assert.deepEqual(modified.sort(),[workflow,policy].sort());assert.equal(Object.keys(next.Resources).length,97);
assert.deepEqual(next.Resources[workflow].DependsOn,baseline.Resources[workflow].DependsOn);
const policySize=JSON.stringify(next.Resources[policy].Properties.PolicyDocument).length;assert(policySize<10240);
const dir=join(root,'artifacts/step14b/launch-control-template-'+randomUUID());mkdirSync(dir);
const save=(name:string,v:unknown)=>writeFileSync(join(dir,name),JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>'),{flag:'wx'});
save('control.NOT-APPROVED.redacted.json',next);
const review={awsCalls:0,deployAuthorized:false,baselineHash:summary.templateHash,templateHash:contentHash(Buffer.from(JSON.stringify(next))),modified,added:0,deleted:0,unchangedResources:95,preservedGateIntrinsics:8,parentPolicyCharacters:policySize,plannedDispatcherVersion:2,versionStillRequiresPostDeploymentVerification:true};save('review.json',review);
console.log(JSON.stringify({directory:relative(root,dir).replaceAll('\\','/'),...review}));
