import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DescribeTasksCommand, ECSClient } from '@aws-sdk/client-ecs';
import { scientificStagesV2, scientificWorkKeyV2 } from './scientific-work-contract-v2.js';

/** Fixed smoke limits mirror the independent validator, not the larger local
 * research profile. Construct per invocation; never share its abort signal. */
export function finalizerReadPortV2(client:S3Client,scope:{account:string;campaignId:string;configurationHash:string},signal:AbortSignal) {
  scope={...scope};
  if(!/^[0-9]{12}$/.test(scope.account))throw new Error('invalid artifact owner');
  const prefixes=scientificStagesV2.map(stage=>scientificWorkKeyV2(scope.campaignId,scope.configurationHash,stage));
  return async(key:string,version:string):Promise<Uint8Array>=>{
    signal.throwIfAborted();
    const prefix=prefixes.find(p=>key===p+'/manifest.json'||key.startsWith(p+'/objects/'));
    if(!prefix||!(key===prefix+'/manifest.json'||/^[a-f0-9]{64}$/.test(key.slice((prefix+'/objects/').length)))
      ||typeof version!=='string'||!version||version==='null'||version.length>1024||/[\x00-\x1f\x7f]/.test(version))
      throw new Error('artifact outside finalizer scope');
    if(await client.config.maxAttempts()!==2||await client.config.region()!=='us-east-1')throw new Error('invalid reader SDK');
    const limit=key.endsWith('/manifest.json')?262144:1048576;
    const response=await client.send(new GetObjectCommand({Bucket:`adaptive-rho-dev-artifacts-${scope.account}-us-east-1`,
      ExpectedBucketOwner:scope.account,Key:key,VersionId:version}),{abortSignal:signal});
    const stream=response.Body as (AsyncIterable<Uint8Array>&{destroy?:()=>void})|undefined;
    try {
      if(response.$metadata.httpStatusCode!==200||response.VersionId!==version||!stream
        ||!Number.isSafeInteger(response.ContentLength)||response.ContentLength!<0||response.ContentLength!>limit)
        throw new Error('invalid versioned artifact response');
      const chunks:Buffer[]=[];let total=0;
      for await(const chunk of stream){signal.throwIfAborted();
        if(!(chunk instanceof Uint8Array))throw new Error('invalid artifact chunk');
        total+=chunk.byteLength;if(total>limit||total>response.ContentLength!)throw new Error('oversized artifact');
        chunks.push(Buffer.from(chunk));}
      signal.throwIfAborted();if(total!==response.ContentLength)throw new Error('truncated artifact');
      return Buffer.concat(chunks,total);
    } finally {stream?.destroy?.();}
  };
}

/** Only the named worker in the exact trusted cluster may prove completion.
 * Missing/ambiguous containers and partial ECS failures are not success. */
export function finalizerObservePortV2(client:ECSClient,account:string) {
  if(!/^[0-9]{12}$/.test(account))throw new Error('invalid task owner');
  const cluster=`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`;
  const prefix=`arn:aws:ecs:us-east-1:${account}:task/adaptive-rho-dev-execution/`;
  return async(taskArn:string,signal:AbortSignal)=>{
    signal.throwIfAborted();
    if(!taskArn.startsWith(prefix)||!/^[a-f0-9]{32}$/.test(taskArn.slice(prefix.length)))throw new Error('foreign finalizer task');
    if(await client.config.maxAttempts()!==1||await client.config.region()!=='us-east-1')throw new Error('invalid observer SDK');
    const result=await client.send(new DescribeTasksCommand({cluster,tasks:[taskArn]}),{abortSignal:signal});
    signal.throwIfAborted();const task=result.tasks?.[0];
    if(result.failures?.length||result.tasks?.length!==1||task?.taskArn!==taskArn||task.clusterArn!==cluster
      ||task.lastStatus!=='STOPPED'||task.containers?.length!==1||task.containers[0].name!=='worker'
      ||task.containers[0].lastStatus!=='STOPPED'||!Number.isSafeInteger(task.containers[0].exitCode))
      throw new Error('unconfirmed worker stop');
    return {taskArn,lastStatus:task.lastStatus,exitCode:task.containers[0].exitCode!};
  };
}
