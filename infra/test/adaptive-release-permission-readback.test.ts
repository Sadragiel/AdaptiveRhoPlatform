import test from 'node:test';import assert from 'node:assert/strict';
import {readAdaptiveReleasePermissions} from '../scripts/support/adaptive-release-permission-readback.js';
const account='000000000000';
function fixture(){const calls:any[]=[];return{calls,call:async(op:string,q:any)=>{calls.push({op,q});const role=q.RoleName;
  if(op==='iam:get-role')return{Role:{RoleName:role,RoleId:'AROA'+role,Arn:`arn:aws:iam::${account}:role/${role}`,AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[]}}};
  if(op==='iam:list-role-policies')return{PolicyNames:['Inline']};if(op==='iam:get-role-policy')return{PolicyDocument:encodeURIComponent(JSON.stringify({Version:'2012-10-17',Statement:[]}))};
  if(op==='iam:list-attached-role-policies')return{AttachedPolicies:[{PolicyName:'Managed',PolicyArn:`arn:aws:iam::${account}:policy/Managed`}]};
  if(op==='iam:get-policy')return{Policy:{Arn:q.PolicyArn,DefaultVersionId:'v2'}};if(op==='iam:get-policy-version')return{PolicyVersion:{IsDefaultVersion:true,Document:encodeURIComponent(JSON.stringify({Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'x:y',Resource:'*'}]}))}};
  throw Error(op);}};}
test('permission readback is bounded, account-redacted and stable',async()=>{const f=fixture(),a=await readAdaptiveReleasePermissions(account,f.call),b=await readAdaptiveReleasePermissions(account,f.call);
 assert.equal(a.hash,b.hash);assert(!JSON.stringify(a.readback).includes(account));assert.equal(f.calls.length,24);});
test('permission readback refuses pagination and foreign managed policies',async()=>{const a=fixture(),base=a.call;a.call=async(op:string,q:any)=>op==='iam:list-role-policies'?{PolicyNames:[],Marker:'next'}:base(op,q);
 await assert.rejects(readAdaptiveReleasePermissions(account,a.call));const b=fixture(),prior=b.call;b.call=async(op:string,q:any)=>op==='iam:list-attached-role-policies'?{AttachedPolicies:[{PolicyName:'AWS',PolicyArn:'arn:aws:iam::aws:policy/ReadOnlyAccess'}]}:prior(op,q);
 await assert.rejects(readAdaptiveReleasePermissions(account,b.call));});

test('immutable managed documents are reused only for the same policy ID and version',async()=>{
 const f=fixture(),base=f.call,cached=new Map<string,unknown>();
 let policyId='ANPAEXISTING',version='v2';
 f.call=async(op:string,q:any)=>{
  const result=await base(op,q);
  if(op==='iam:get-policy')return{Policy:{Arn:q.PolicyArn,PolicyId:policyId,DefaultVersionId:version}};
  return result;
 };
 const a=await readAdaptiveReleasePermissions(account,f.call,cached);
 const reads=()=>f.calls.filter(x=>x.op==='iam:get-policy-version').length;
 assert.equal(reads(),1);
 const b=await readAdaptiveReleasePermissions(account,f.call,cached);
 assert.equal(a.hash,b.hash);assert.equal(reads(),1);
 policyId='ANPARECREATED';
 await readAdaptiveReleasePermissions(account,f.call,cached);
 assert.equal(reads(),2);
 version='v3';
 const updated=await readAdaptiveReleasePermissions(account,f.call,cached);
 assert.notEqual(updated.hash,a.hash);assert.equal(reads(),3);
 assert.equal(f.calls.filter(x=>x.op==='iam:get-role-policy').length,8);
});



test('bounded concurrent IAM readback returns the exact serial permission pin',async()=>{
 const f=fixture(),base=f.call;
 const names=['Fifth','Fourth','Third','Second','First'];
 let active=0,peak=0;
 const call:typeof base=async(op,q)=>{
  if(op==='iam:list-attached-role-policies')return {AttachedPolicies:names.map(PolicyName=>({
   PolicyName,PolicyArn:`arn:aws:iam::${account}:policy/${PolicyName}`,
  }))};
  if(op==='iam:get-policy'){
   active++;peak=Math.max(peak,active);
   try{await new Promise<void>(resolve=>setImmediate(resolve));return await base(op,q);}
   finally{active--;}
  }
  return base(op,q);
 };
 const serial=await readAdaptiveReleasePermissions(account,call);
 assert.equal(peak,1);
 peak=0;
 const concurrent=await readAdaptiveReleasePermissions(account,call,undefined,4);
 assert.equal(peak,4);
 assert.deepEqual(concurrent,serial);
 await assert.rejects(readAdaptiveReleasePermissions(account,call,undefined,5));
});
