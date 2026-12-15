/** Read-only, exact role/policy configuration inspection. This is NOT an IAM
 * simulator or proof that SCPs, session policies and resource policies allow
 * deployment. The separate effective-permission gate remains mandatory. */
import assert from 'node:assert/strict';
import type {ReleaseAwsCall,ReleaseInventory} from './adaptive-release-cfn-transport.js';

export function decodeReleasePolicy(raw:any){
  if(typeof raw==='string'){try{return JSON.parse(raw);}catch{return JSON.parse(decodeURIComponent(raw));}}
  assert(raw&&typeof raw==='object'&&!Array.isArray(raw));return raw;
}
/** Resolve only known resource identities; never guess an unknown intrinsic. */
export function resolveReleaseIamValue(v:any,template:any,inventory:ReleaseInventory,account:string):any {
  if(Array.isArray(v))return v.map(x=>resolveReleaseIamValue(x,template,inventory,account));
  if(!v||typeof v!=='object')return v;
  if(Object.hasOwn(v,'Ref')){assert.deepEqual(Object.keys(v),['Ref']);
    const builtins:Record<string,string>={'AWS::AccountId':account,'AWS::Region':'us-east-1','AWS::Partition':'aws'};
    if(builtins[v.Ref])return builtins[v.Ref];assert(inventory[v.Ref],'unknown resource reference: '+v.Ref);return inventory[v.Ref].physicalId;}
  if(Object.hasOwn(v,'Fn::GetAtt')){assert.deepEqual(Object.keys(v),['Fn::GetAtt']);const [id,attr]=v['Fn::GetAtt'];assert.equal(attr,'Arn');
    const resource=template.Resources[id],observed=inventory[id];assert(resource&&observed);assert.equal(resource.Type,observed.type);
    const p=resource.Properties;
    if(resource.Type==='AWS::Lambda::Function'){assert.equal(p.FunctionName,observed.physicalId);return `arn:aws:lambda:us-east-1:${account}:function:${p.FunctionName}`;}
    if(resource.Type==='AWS::ECS::Cluster'){const arn=`arn:aws:ecs:us-east-1:${account}:cluster/${p.ClusterName}`;
      assert([p.ClusterName,arn].includes(observed.physicalId));return arn;}
    if(resource.Type==='AWS::SQS::Queue'){assert.equal(observed.physicalId,`https://sqs.us-east-1.amazonaws.com/${account}/${p.QueueName}`);
      return `arn:aws:sqs:us-east-1:${account}:${p.QueueName}`;}
    if(resource.Type==='AWS::Logs::LogGroup'){assert.equal(observed.physicalId,p.LogGroupName);return `arn:aws:logs:us-east-1:${account}:log-group:${p.LogGroupName}:*`;}
    assert.equal(resource.Type,'AWS::IAM::Role');assert.equal(p.RoleName,observed.physicalId);return `arn:aws:iam::${account}:role${p.Path??'/'}${p.RoleName}`;}
  if(Object.hasOwn(v,'Fn::Join')){assert.deepEqual(Object.keys(v),['Fn::Join']);const [separator,parts]=v['Fn::Join'];assert.equal(typeof separator,'string');
    const values=resolveReleaseIamValue(parts,template,inventory,account);assert(values.every((x:any)=>typeof x==='string'));return values.join(separator);}
  assert(!Object.keys(v).some(k=>k.startsWith('Fn::')),'unsupported IAM intrinsic');
  return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,resolveReleaseIamValue(x,template,inventory,account)]));
}
function complete(v:any){assert(!v.IsTruncated&&!v.Marker&&!v.NextToken,'partial IAM policy inventory');}
export async function inspectReleaseIamDocuments(template:any,inventory:ReleaseInventory,account:string,ids:string[],call:ReleaseAwsCall){
  assert.match(account,/^\d{12}$/);assert.equal(account.length,12);assert.equal(new Set(ids).size,ids.length);
  const resolve=(v:any)=>resolveReleaseIamValue(v,template,inventory,account),out:Record<string,any>={},policies=new Map<string,any>();
  async function managed(id:string){
    if(policies.has(id))return policies.get(id);const r=template.Resources[id],p=r?.Properties;assert.equal(r?.Type,'AWS::IAM::ManagedPolicy');
    const arn=inventory[id]?.physicalId;assert.equal(arn,`arn:aws:iam::${account}:policy${p.Path??'/'}${p.ManagedPolicyName}`);
    const meta=(await call('iam:get-policy',{PolicyArn:arn})).Policy;assert.equal(meta?.Arn,arn);assert.equal(meta.PolicyName,p.ManagedPolicyName);assert.equal(meta.IsAttachable,true);
    assert.match(meta.DefaultVersionId,/^v[1-9][0-9]*(?:\.[A-Za-z0-9-]*)?$/);assert(!/[\r\n]/.test(meta.DefaultVersionId));
    const response=(await call('iam:get-policy-version',{PolicyArn:arn,VersionId:meta.DefaultVersionId})).PolicyVersion;
    assert.equal(response?.VersionId,meta.DefaultVersionId);assert.equal(response.IsDefaultVersion,true);
    const document=decodeReleasePolicy(response.Document);assert.deepEqual(document,resolve(p.PolicyDocument),'managed policy drift: '+id);
    // Catch a default-version flip between metadata and document reads.
    const after=(await call('iam:get-policy',{PolicyArn:arn})).Policy;assert.equal(after?.Arn,arn);assert.equal(after.DefaultVersionId,meta.DefaultVersionId);
    const proof={arn,version:meta.DefaultVersionId,document};policies.set(id,proof);return proof;
  }
  for(const id of ids){const r=template.Resources[id],p=r?.Properties;assert(r&&inventory[id]);
    if(r.Type==='AWS::IAM::ManagedPolicy'){out[id]=await managed(id);continue;}
    assert.equal(r.Type,'AWS::IAM::Role');assert.equal(inventory[id].physicalId,p.RoleName);
    const role=(await call('iam:get-role',{RoleName:p.RoleName})).Role,arn=`arn:aws:iam::${account}:role${p.Path??'/'}${p.RoleName}`;
    assert.equal(role?.Arn,arn);assert.equal(role.RoleName,p.RoleName);assert.equal(role.Path,p.Path??'/');
    assert.equal(role.PermissionsBoundary?.PermissionsBoundaryArn,p.PermissionsBoundary?resolve(p.PermissionsBoundary):undefined);
    assert.deepEqual(decodeReleasePolicy(role.AssumeRolePolicyDocument),resolve(p.AssumeRolePolicyDocument),'role trust drift: '+id);
    const inline=await call('iam:list-role-policies',{RoleName:p.RoleName}),attached=await call('iam:list-attached-role-policies',{RoleName:p.RoleName});complete(inline);complete(attached);
    const separate=Object.values<any>(template.Resources).filter(x=>x.Type==='AWS::IAM::Policy'&&x.Properties.Roles?.some((v:any)=>v.Ref===id));
    for(const v of separate)assert.deepEqual(v.Properties.Roles,[{Ref:id}],'shared standalone inline policy requires separate review');
    const inlineSources=[...(p.Policies??[]),...separate.map(x=>x.Properties)];
    const expected=new Map<string,any>(inlineSources.map((x:any)=>[x.PolicyName,x.PolicyDocument]));assert.equal(expected.size,inlineSources.length);
    assert.deepEqual([...inline.PolicyNames].sort(),[...expected.keys()].sort(),'inline policy inventory drift: '+id);
    const managedArns=(p.ManagedPolicyArns??[]).map(resolve);assert.deepEqual(attached.AttachedPolicies.map((x:any)=>x.PolicyArn).sort(),managedArns.slice().sort(),'attached policy inventory drift: '+id);
    const documents:Record<string,any>={};
    for(const [name,doc] of expected){const actual=await call('iam:get-role-policy',{RoleName:p.RoleName,PolicyName:name});assert.equal(actual.RoleName,p.RoleName);assert.equal(actual.PolicyName,name);
      documents[name]=decodeReleasePolicy(actual.PolicyDocument);assert.deepEqual(documents[name],resolve(doc),'inline policy drift: '+id+'/'+name);}
    const attachedDocuments:Record<string,any>={};
    for(const v of p.ManagedPolicyArns??[]){assert(typeof v==='object'&&v.Ref,'external/untracked managed policy needs separate review');attachedDocuments[v.Ref]=await managed(v.Ref);}
    out[id]={arn,trust:decodeReleasePolicy(role.AssumeRolePolicyDocument),inline:documents,managed:attachedDocuments};
  }
  return out;
}
