import {DescribeTasksCommand,type ECSClient} from '@aws-sdk/client-ecs';
/** Completion observation must distinguish RUNNING from failed/missing tasks.
 * The ledger supplies exact task ARN; worker reports are never trusted here. */
export function scientificCompletionEcsV2(client:ECSClient,account:string){
 if(!/^[0-9]{12}$/.test(account))throw Error('invalid completion account');
 const cluster=`arn:aws:ecs:us-east-1:${account}:cluster/adaptive-rho-dev-execution`,prefix=`arn:aws:ecs:us-east-1:${account}:task/adaptive-rho-dev-execution/`;
 return async(taskArn:string,signal:AbortSignal)=>{
  signal.throwIfAborted();if(!taskArn.startsWith(prefix)||!/^[a-f0-9]{32}$/.test(taskArn.slice(prefix.length)))throw Error('foreign completion task');
  if(await client.config.maxAttempts()!==1||await client.config.region()!=='us-east-1')throw Error('invalid completion ECS client');
  const r=await client.send(new DescribeTasksCommand({cluster,tasks:[taskArn]}),{abortSignal:signal});signal.throwIfAborted();
  const t=r.tasks?.[0];if(r.failures?.length||r.tasks?.length!==1||t?.taskArn!==taskArn||t.clusterArn!==cluster)throw Error('ambiguous completion observation');
  if(!t.lastStatus||!['PROVISIONING','PENDING','ACTIVATING','RUNNING','DEACTIVATING','STOPPING','DEPROVISIONING','STOPPED'].includes(t.lastStatus))throw Error('unknown completion status');
  if(t.lastStatus!=='STOPPED')return {taskArn,lastStatus:t.lastStatus};
  const c=t.containers?.[0];if(t.containers?.length!==1||c?.name!=='worker'||c.lastStatus!=='STOPPED'||!Number.isSafeInteger(c.exitCode))throw Error('unconfirmed completion exit');
  return {taskArn,lastStatus:t.lastStatus,exitCode:c.exitCode};
 };
}
