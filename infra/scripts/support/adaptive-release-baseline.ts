/** Bounded read-only actual two-stack inventory. No synthetic revision guesses,
 * permissions PASS, writes, launches, or implicit acceptance of partial pages. */
import assert from 'node:assert/strict';
import {releaseHash,type ReleaseStack} from '../../lib/adaptive-release-transaction.js';
import type {ReleaseAwsCall,ReleaseInventory} from './adaptive-release-cfn-transport.js';

const names:ReleaseStack[]=['AdaptiveRhoPlatform-dev-ExecutionPlane','AdaptiveRhoPlatform-dev-ControlPlane'];
export async function readAdaptiveReleaseBaseline(call:ReleaseAwsCall,account:string,now:()=>number){
  assert.match(account,/^\d{12}$/);
  const startedAt=now(),identities={} as Record<ReleaseStack,string>,stacks={} as Record<ReleaseStack,{template:any;inventory:ReleaseInventory;templateHash:string;status:string}>;
  let calls=0,failed=false;
  const read:ReleaseAwsCall=async(op,input)=>{
    assert(!failed&&++calls<=50,'baseline call bound/session poisoned');
    assert(['cloudformation:describe-stacks','cloudformation:get-template','cloudformation:list-stack-resources'].includes(op));
    assert(names.includes(input.StackName as ReleaseStack));
    try{return await call(op,input);}catch(error){failed=true;throw error;}
  };
  for(const name of names){
    const status=await read('cloudformation:describe-stacks',{StackName:name});
    assert(!status.NextToken&&status.Stacks?.length===1,'partial/ambiguous stack status');
    const stack=status.Stacks[0];assert.equal(stack.StackName,name);
    assert.match(stack.StackId,new RegExp(`^arn:aws:cloudformation:us-east-1:${account}:stack/${name}/[A-Za-z0-9-]+$`));
    assert(['CREATE_COMPLETE','UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE'].includes(stack.StackStatus),'unstable stack');
    assert.equal(stack.RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
    identities[name]=stack.StackId;
    const response=await read('cloudformation:get-template',{StackName:name,TemplateStage:'Original'});
    const template=typeof response.TemplateBody==='string'?JSON.parse(response.TemplateBody):response.TemplateBody;
    assert(template?.Resources&&Object.keys(template.Resources).length<=500);
    const inventory:ReleaseInventory={},seen=new Set<string>();let next:string|undefined;
    for(let page=0;page<20;page++){
      const result=await read('cloudformation:list-stack-resources',{StackName:name,...(next?{NextToken:next}:{})});
      assert(Array.isArray(result.StackResourceSummaries));
      for(const resource of result.StackResourceSummaries){
        const id=resource.LogicalResourceId;
        assert(typeof id==='string'&&template.Resources[id]&&!inventory[id],'unknown/duplicate logical resource');
        assert.equal(resource.ResourceType,template.Resources[id].Type);
        assert(typeof resource.PhysicalResourceId==='string'&&resource.PhysicalResourceId.length>0);
        assert(['CREATE_COMPLETE','UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE'].includes(resource.ResourceStatus),'unstable resource');
        inventory[id]={type:resource.ResourceType,physicalId:resource.PhysicalResourceId};
      }
      if(!result.NextToken){next=undefined;break;}
      assert(typeof result.NextToken==='string'&&result.NextToken.length<=4096&&!seen.has(result.NextToken),'invalid/repeated pagination token');
      const token=String(result.NextToken);next=token;seen.add(token);
    }
    assert(!next,'inventory page bound exhausted');
    assert.deepEqual(Object.keys(inventory).sort(),Object.keys(template.Resources).sort(),'incomplete inventory');
    stacks[name]={template,inventory,templateHash:releaseHash(template),status:stack.StackStatus};
  }
  // Recheck both hashes/status after the entire read sequence. This detects
  // concurrent deploy drift; it is not an AWS transactional snapshot.
  for(const name of names){
    const response=await read('cloudformation:get-template',{StackName:name,TemplateStage:'Original'});
    const template=typeof response.TemplateBody==='string'?JSON.parse(response.TemplateBody):response.TemplateBody;
    assert.equal(releaseHash(template),stacks[name].templateHash,'stack drifted during baseline capture');
    const responseStatus=await read('cloudformation:describe-stacks',{StackName:name});
    assert(!responseStatus.NextToken&&responseStatus.Stacks?.length===1);
    assert.equal(responseStatus.Stacks[0].StackId,identities[name],'stack identity changed');
    assert.equal(responseStatus.Stacks[0].RoleARN,`arn:aws:iam::${account}:role/cdk-hnb659fds-cfn-exec-role-${account}-us-east-1`);
    assert.equal(responseStatus.Stacks[0].StackStatus,stacks[name].status,'stack status drifted');
  }
  const at=now();assert(Number.isSafeInteger(at)&&at>=startedAt&&at-startedAt<=300,'baseline expired while reading');
  return {schemaVersion:'14B.release-baseline.1' as const,at,stacks,calls,
    permissionsVerified:false as const,quiescenceVerified:false as const,transactionalSnapshot:false as const};
}
