import type {ECSClient} from '@aws-sdk/client-ecs';
import {watchdogTick,type DurableAdmission} from './durable-execution.js';
import type {AdaptiveTaskLifecycle} from './adaptive-task-lifecycle.js';
import {UpdateCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';

export async function advertiseAdaptiveWatchdogReady(ddb:DynamoDBDocumentClient,table:string,now:number,signal:AbortSignal) {
  if(table!=='adaptive-rho-dev-control-metadata'||!Number.isSafeInteger(now)||now<0||
    await ddb.config.region()!=='us-east-1'||await ddb.config.maxAttempts()!==1)throw Error('invalid adaptive watchdog writer');
  await ddb.send(new UpdateCommand({TableName:table,Key:{pk:'WATCHDOG',sk:'HEALTH'},
    UpdateExpression:'SET adaptive_version = :version, adaptive_last_success = :now',
    ConditionExpression:'last_success = :now',ExpressionAttributeValues:{':version':'14B.adaptive-watchdog.1',':now':now}}),{abortSignal:signal});
}

/** Opt-in mixed inventory. Production handler/IAM must be reviewed before use.
 * Adaptive readiness is advertised only AFTER the entire legacy/scientific/
 * adaptive inventory succeeds. Never advertise it from a worker process. */
export async function mixedAdaptiveWatchdogTick(ecs:ECSClient,ledger:DurableAdmission,cluster:string,now:number,
  lifecycle:Pick<AdaptiveTaskLifecycle,'reconcile'>,signal:AbortSignal,
  existing:{epoch:NonNullable<Parameters<typeof watchdogTick>[4]>;scientific:NonNullable<Parameters<typeof watchdogTick>[5]>},
  advertiseAdaptiveReady:(now:number,signal:AbortSignal)=>Promise<void>) {
  signal.throwIfAborted();
  const result=await watchdogTick(ecs,ledger,cluster,now,existing.epoch,existing.scientific,async(arn,tags)=>{
    if(!tags.AdaptiveCampaignId||!tags.AdaptiveAttemptId)throw Error('adaptive inventory missing identity');
    return lifecycle.reconcile(tags.AdaptiveCampaignId,tags.AdaptiveAttemptId,arn,signal);
  });
  signal.throwIfAborted();await advertiseAdaptiveReady(now,signal);
  return result;
}
