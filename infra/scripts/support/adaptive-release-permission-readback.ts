/** Read-only, bounded snapshot of the two principals which can mutate a CDK
 * release: the deployment role and the stack execution role.  The snapshot is
 * compared with the hash in the user-reviewed manifest; merely having broader
 * live permissions never authorizes their use. */
import assert from 'node:assert/strict';
import {releaseHash} from '../../lib/adaptive-release-transaction.js';
import type {ReleaseAwsCall} from './adaptive-release-cfn-transport.js';

const decode=(v:unknown)=>{if(v&&typeof v==='object'&&!Array.isArray(v))return structuredClone(v);assert.equal(typeof v,'string');return JSON.parse(decodeURIComponent(v as string));};
const noPage=(v:any)=>assert(!v.Marker&&!v.IsTruncated,'IAM pagination requires a new bounded review');
export async function readAdaptiveReleasePermissions(account:string,call:ReleaseAwsCall,immutableDocuments?:Map<string,unknown>,parallelism=1){
  assert(Number.isSafeInteger(parallelism)&&parallelism>=1&&parallelism<=4);
  assert.match(account,/^\d{12}$/);const roleNames=['AdaptiveRhoPlatformDeploymentRole',`cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`],roles:any={};
  for(const RoleName of roleNames){
    const role=(await call('iam:get-role',{RoleName})).Role;assert.equal(role.RoleName,RoleName);assert.equal(role.Arn,`arn:aws:iam::${account}:role/${RoleName}`);
    const inline=await call('iam:list-role-policies',{RoleName});noPage(inline);const attached=await call('iam:list-attached-role-policies',{RoleName});noPage(attached);
    assert((inline.PolicyNames?.length??0)<=20&&(attached.AttachedPolicies?.length??0)<=20,'IAM policy inventory bound exceeded');
    const inlineDocuments:Record<string,unknown>={};for(const PolicyName of [...(inline.PolicyNames??[])].sort()){
      assert.match(PolicyName,/^[A-Za-z0-9_+=,.@-]{1,128}$/);const p=await call('iam:get-role-policy',{RoleName,PolicyName});inlineDocuments[PolicyName]=decode(p.PolicyDocument);}
    const managedDocuments:Record<string,unknown>={};
    const policies=[...(attached.AttachedPolicies??[])].sort((a:any,b:any)=>a.PolicyArn.localeCompare(b.PolicyArn));
    const readPolicy=async(p:any)=>{
      assert.equal(p.PolicyArn,`arn:aws:iam::${account}:policy/${p.PolicyName}`);const meta=(await call('iam:get-policy',{PolicyArn:p.PolicyArn})).Policy;
      assert.equal(meta.Arn,p.PolicyArn);assert.match(meta.DefaultVersionId,/^v[1-9][0-9]*$/);
      // The policy ID changes when an ARN is deleted and recreated. Reuse only
      // bytes already read for that same immutable policy ID and version.
      const cacheKey=immutableDocuments&&typeof meta.PolicyId==='string'&&/^ANPA[A-Z0-9]+$/.test(meta.PolicyId)
        ?JSON.stringify([p.PolicyArn,meta.PolicyId,meta.DefaultVersionId]):undefined;
      let document=cacheKey?immutableDocuments!.get(cacheKey):undefined;
      if(document===undefined){
        const version=(await call('iam:get-policy-version',{PolicyArn:p.PolicyArn,VersionId:meta.DefaultVersionId})).PolicyVersion;
        assert.equal(version.IsDefaultVersion,true);
        if(version.VersionId!==undefined)assert.equal(version.VersionId,meta.DefaultVersionId);
        document=decode(version.Document);
        if(cacheKey)immutableDocuments!.set(cacheKey,structuredClone(document));
      }
      return {name:p.PolicyName,value:{version:meta.DefaultVersionId,document}};
    };
    for(let offset=0;offset<policies.length;offset+=parallelism){
      const batch=await Promise.allSettled(policies.slice(offset,offset+parallelism).map(readPolicy));
      for(const read of batch){
        if(read.status==='rejected')throw read.reason;
        managedDocuments[read.value.name]=read.value.value;
      }
    }
    roles[RoleName]={roleId:role.RoleId,trust:role.AssumeRolePolicyDocument,inline:inlineDocuments,managed:managedDocuments};
  }
  // Account IDs are structural here and are replaced before hashing/persisting,
  // so the manifest can remain safely committed and rebound at execution.
  const redacted=JSON.parse(JSON.stringify({schemaVersion:'14B.adaptive-release-permissions.1',roles}).replaceAll(account,'<ACCOUNT_ID>'));
  return {readback:redacted,hash:releaseHash(redacted)};
}
