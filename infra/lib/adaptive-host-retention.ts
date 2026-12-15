import assert from 'node:assert/strict';
import {contentHash} from './cloud-worker-contract.js';

/** Local proposal only. Does NOT authorize publishing or executing a change
 * set, remove Conditional replacement, or make post-deploy identity checks
 * optional. Keep the published host release and its source pins unchanged. */
export function retainAdaptiveGatewayUrl(target:any,expectedHash:string){
 assert.equal(contentHash(Buffer.from(JSON.stringify(target))),expectedHash,'unreviewed host template');
 const url=target?.Resources?.AdaptiveGatewayUrl,task=target?.Resources?.AdaptiveWorkerTask;
 assert.equal(url?.Type,'AWS::Lambda::Url');
 assert.deepEqual(url.Properties,{AuthType:'AWS_IAM',InvokeMode:'BUFFERED',
  TargetFunctionArn:{'Fn::GetAtt':['AdaptiveGatewayFunction','Arn']},Qualifier:'worker-ingress'});
 assert.equal(url.DependsOn,'AdaptiveGatewayAlias');
 assert.equal(url.DeletionPolicy,undefined);assert.equal(url.UpdateReplacePolicy,undefined);
 assert.equal(task?.DeletionPolicy,'Retain');assert.equal(task?.UpdateReplacePolicy,'Retain');
 assert.equal(target.Resources.AdaptiveGatewayFunction.Properties.ReservedConcurrentExecutions,0);
 const next=structuredClone(target);
 next.Resources.AdaptiveGatewayUrl.DeletionPolicy='Retain';
 next.Resources.AdaptiveGatewayUrl.UpdateReplacePolicy='Retain';
 return {template:next,changedAttributes:['AdaptiveGatewayUrl.DeletionPolicy','AdaptiveGatewayUrl.UpdateReplacePolicy'],
  changesResourceProperties:false,executeAuthorized:false,launchAuthorized:false};
}
