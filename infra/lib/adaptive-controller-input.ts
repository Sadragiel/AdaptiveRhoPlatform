import type {S3Client} from '@aws-sdk/client-s3';
import {adaptiveEpochBundle,type AdaptiveControllerScope} from './adaptive-controller-scope.js';
import {AdaptiveVersionedObjects} from './adaptive-versioned-objects.js';
import type {AdaptiveInput} from './adaptive-task-lifecycle.js';
import {adaptiveBounded} from './adaptive-worker-http.js';

/** Content-addressed controller input with one conditional create per key and
 * exact-version read-only reconciliation of any uncertain result. */
export class AdaptiveControllerInputs {
 private readonly scope:AdaptiveControllerScope;
 private readonly source:Buffer;
 private readonly objects:AdaptiveVersionedObjects;
 constructor(s3:S3Client,scope:AdaptiveControllerScope,source:Uint8Array){
  this.scope=structuredClone(scope);
  this.source=Buffer.from(source);
  this.objects=new AdaptiveVersionedObjects(s3,scope.runtime.cluster.split(':')[4],
   scope.runtime.bucket,[`adaptive/${scope.campaign}/`],
   {calls:128,bytes:64*1048576,objectBytes:12*1048576,writes:16,readAttempts:1});
 }
 async forPlan(plan:unknown,signal:AbortSignal):Promise<AdaptiveInput>{
  const {bytes,key,sha256}=adaptiveEpochBundle(this.scope,this.source,plan);
  const version=await adaptiveBounded(signal,20000,bounded=>this.objects.putIfAbsent(key,bytes,bounded));
  return {key,version,sha256,bytes:bytes.length};
 }
}
