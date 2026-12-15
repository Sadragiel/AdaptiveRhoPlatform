/** Exact AWS adapters for the two non-CloudFormation release milestones.
 * Construction is inert. The caller must use a mutation-enabled, explicitly
 * approved release session before put() can reach AWS. */
import assert from 'node:assert/strict';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {releaseHash} from '../../lib/adaptive-release-transaction.js';
import type {AdaptiveReleaseAuxiliaryPlan,AdaptiveReleaseAuxiliaryPorts,AdaptiveReleaseAuxiliaryReceipt} from '../../lib/adaptive-release-auxiliary.js';
import {parseLaunchPlanV2} from '../../lib/scientific-launch-plan-v2.js';
import {readScientificUpstreamRegistryItemV2,type ScientificUpstreamProfileV2} from '../../lib/scientific-upstream-registry-v2.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';
const nowReceipt=(p:AdaptiveReleaseAuxiliaryPlan,now:number):AdaptiveReleaseAuxiliaryReceipt=>({schemaVersion:'14B.adaptive-release-auxiliary-receipt.1',kind:p.kind,planHash:releaseHash(p),payloadHash:p.payloadHash,identityHash:p.identityHash,observedAt:now});
function createImmutableJsonPorts(input:{account:string;kind:'scientific-launch-plan'|'launch-capsule';key:string;raw:string},call:ReleaseAwsCall,now:()=>number):AdaptiveReleaseAuxiliaryPorts{
 assert.match(input.account,/^\d{12}$/);const bytes=Buffer.from(input.raw),hash=contentHash(bytes),bucket=`adaptive-rho-dev-artifacts-${input.account}-us-east-1`;
 const check=(p:AdaptiveReleaseAuxiliaryPlan,o:any)=>{assert.equal(p.kind,input.kind);assert.equal(p.payloadHash,hash);assert.equal(p.identityHash,releaseHash({bucket:'<ACCOUNT_ARTIFACT_BUCKET>',key:input.key}));assert.equal(o.ContentLength,bytes.length);assert.equal(o.ServerSideEncryption,'AES256');assert(o.VersionId&&o.VersionId!=='null');assert.equal(contentHash(Buffer.from(o.Body)),hash);assert.equal(Buffer.from(o.Body).toString('utf8'),input.raw);return nowReceipt(p,now());};
 return {now,async inspect(p){try{return check(p,await call('s3:get-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:input.key,ChecksumMode:'ENABLED'}));}catch(e:any){if(/NoSuchKey|not exist|404/.test(String(e?.message)))return null;throw e;}},
  async put(p){const result=await call('s3:put-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:input.key,Body:bytes,ContentType:'application/json',ServerSideEncryption:'AES256',IfNoneMatch:'*'});assert(result.VersionId&&result.VersionId!=='null');return check(p,await call('s3:get-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:input.key,VersionId:result.VersionId,ChecksumMode:'ENABLED'}));}};
}
export function createScientificLaunchPlanAuxiliaryPorts(input:{account:string;raw:string},call:ReleaseAwsCall,now:()=>number):AdaptiveReleaseAuxiliaryPorts{
 const parsed=parseLaunchPlanV2(Buffer.from(input.raw));assert.equal(parsed.account,input.account);assert.equal(JSON.stringify(parsed),input.raw,'launch plan must use canonical compact JSON');const hash=contentHash(Buffer.from(input.raw));
 return createImmutableJsonPorts({account:input.account,kind:'scientific-launch-plan',raw:input.raw,key:`scientific-v2/launch-plans/${parsed.campaignId}/${hash.slice(7)}.json`},call,now);
}
export async function resolveScientificLaunchPlanReference(input:{account:string;raw:string},call:ReleaseAwsCall){
 const plan=parseLaunchPlanV2(Buffer.from(input.raw));assert.equal(plan.account,input.account);assert.equal(JSON.stringify(plan),input.raw);const bytes=Buffer.from(input.raw),sha256=contentHash(bytes),key=`scientific-v2/launch-plans/${plan.campaignId}/${sha256.slice(7)}.json`,bucket=`adaptive-rho-dev-artifacts-${input.account}-us-east-1`;
 const observed=await call('s3:get-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:key,ChecksumMode:'ENABLED'});assert(observed.VersionId&&observed.VersionId!=='null');assert.equal(observed.ContentLength,bytes.length);assert.equal(observed.ServerSideEncryption,'AES256');assert.equal(contentHash(Buffer.from(observed.Body)),sha256);assert.equal(Buffer.from(observed.Body).toString('utf8'),input.raw);
 return {key,version:String(observed.VersionId),sha256,bytes:bytes.length};
}
export function createLaunchCapsuleAuxiliaryPorts(input:{account:string;campaignId:string;raw:string},call:ReleaseAwsCall,now:()=>number):AdaptiveReleaseAuxiliaryPorts{
 assert.match(input.account,/^\d{12}$/);assert.match(input.campaignId,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);const bytes=Buffer.from(input.raw),hash=contentHash(bytes),key=`adaptive-launch/${input.campaignId}/${hash.slice(7)}.json`,bucket=`adaptive-rho-dev-artifacts-${input.account}-us-east-1`;
 const check=(p:AdaptiveReleaseAuxiliaryPlan,o:any)=>{assert.equal(p.kind,'launch-capsule');assert.equal(p.payloadHash,hash);assert.equal(p.identityHash,releaseHash({bucket:'<ACCOUNT_ARTIFACT_BUCKET>',key}));assert.equal(o.ContentLength,bytes.length);assert.equal(o.ServerSideEncryption,'AES256');assert(o.VersionId&&o.VersionId!=='null');assert.equal(contentHash(Buffer.from(o.Body)),hash);assert.equal(Buffer.from(o.Body).toString('utf8'),input.raw);return nowReceipt(p,now());};
 return {now,async inspect(p){try{return check(p,await call('s3:get-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:key,ChecksumMode:'ENABLED'}));}catch(e:any){if(/NoSuchKey|not exist|404/.test(String(e?.message)))return null;throw e;}},
  async put(p){const result=await call('s3:put-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:key,Body:bytes,ContentType:'application/json',ServerSideEncryption:'AES256',IfNoneMatch:'*'});assert(result.VersionId&&result.VersionId!=='null');return check(p,await call('s3:get-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:key,VersionId:result.VersionId,ChecksumMode:'ENABLED'}));}};
}
export async function resolveLaunchCapsuleReference(input:{account:string;campaignId:string;raw:string},call:ReleaseAwsCall){
 assert.match(input.account,/^\d{12}$/);assert.match(input.campaignId,/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/);const bytes=Buffer.from(input.raw),sha256=contentHash(bytes),key=`adaptive-launch/${input.campaignId}/${sha256.slice(7)}.json`,bucket=`adaptive-rho-dev-artifacts-${input.account}-us-east-1`;
 const observed=await call('s3:get-object',{Bucket:bucket,ExpectedBucketOwner:input.account,Key:key,ChecksumMode:'ENABLED'});assert(observed.VersionId&&observed.VersionId!=='null');assert.equal(observed.ContentLength,bytes.length);assert.equal(observed.ServerSideEncryption,'AES256');assert.equal(contentHash(Buffer.from(observed.Body)),sha256);assert.equal(Buffer.from(observed.Body).toString('utf8'),input.raw);
 return JSON.stringify({key,version:String(observed.VersionId),sha256,bytes:bytes.length});
}
export function createScientificRoutingAuxiliaryPorts(input:{profile:ScientificUpstreamProfileV2;row:any},call:ReleaseAwsCall,now:()=>number):AdaptiveReleaseAuxiliaryPorts{
 const profile=structuredClone(input.profile),row=structuredClone(input.row);readScientificUpstreamRegistryItemV2(profile,row);const payloadHash=releaseHash(row),identityHash=releaseHash({table:'adaptive-rho-dev-control-metadata',pk:row.pk,sk:row.sk});
 const av=Object.fromEntries(Object.entries(row).map(([k,v])=>{assert.equal(typeof v,'string');return[k,{S:v}];}));
 const check=(p:AdaptiveReleaseAuxiliaryPlan,item:any)=>{assert.equal(p.kind,'scientific-upstream-routing');assert.equal(p.payloadHash,payloadHash);assert.equal(p.identityHash,identityHash);assert(item);const actual=Object.fromEntries(Object.entries<any>(item).map(([k,v])=>{assert.deepEqual(Object.keys(v),['S']);return[k,v.S];}));readScientificUpstreamRegistryItemV2(profile,actual);assert.deepEqual(actual,row,'scientific routing row drift');return nowReceipt(p,now());};
 return {now,async inspect(p){const r=await call('dynamodb:get-item',{TableName:'adaptive-rho-dev-control-metadata',ConsistentRead:true,Key:{pk:{S:row.pk},sk:{S:row.sk}}});return r.Item?check(p,r.Item):null;},
  async put(p){await call('dynamodb:put-item',{TableName:'adaptive-rho-dev-control-metadata',Item:av,ConditionExpression:'attribute_not_exists(pk) AND attribute_not_exists(sk)',ReturnConsumedCapacity:'NONE'});const r=await call('dynamodb:get-item',{TableName:'adaptive-rho-dev-control-metadata',ConsistentRead:true,Key:{pk:{S:row.pk},sk:{S:row.sk}}});return check(p,r.Item);}};
}
