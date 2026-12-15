/** Explicit registrar adapter, never imported by a Lambda entrypoint. Caller
 * must separately authorize registration after actual version/IAM readback.
 * No grants, funding, activation or starts. Never automatically retry a write. */
import assert from 'node:assert/strict';
import {scientificUpstreamRegistryItemV2,readScientificUpstreamRegistryItemV2,type ScientificUpstreamProfileV2,type ScientificUpstreamBindingV2} from './scientific-upstream-registry-v2.js';
export interface UpstreamRegistrationPortV2 {
 get(input:{TableName:string;Key:{pk:string;sk:string};ConsistentRead:true},signal:AbortSignal):Promise<{Item?:unknown}>;
 put(input:{TableName:string;Item:unknown;ConditionExpression:string;ExpressionAttributeNames:Record<string,string>},signal:AbortSignal):Promise<unknown>;
}
export async function sealScientificUpstreamRegistryV2(p:ScientificUpstreamProfileV2,b:ScientificUpstreamBindingV2,port:UpstreamRegistrationPortV2,signal:AbortSignal){
 const item=scientificUpstreamRegistryItemV2(p,b),request={TableName:'adaptive-rho-dev-control-metadata',Key:{pk:item.pk,sk:item.sk},ConsistentRead:true as const};
 const read=async()=>{signal.throwIfAborted();const result=await port.get(request,signal);signal.throwIfAborted();return result.Item;},
  confirm=(row:unknown)=>{readScientificUpstreamRegistryItemV2(p,row);assert.deepEqual(row,item,'existing immutable registry differs; never overwrite');};
 const before=await read();if(before!==undefined){confirm(before);return{status:'ALREADY_SEALED' as const,digest:item.digest,writes:0,launchAuthorized:false};}
 let status:'CREATED'|'CONCURRENT_IDENTICAL'='CREATED';
 try{signal.throwIfAborted();await port.put({TableName:request.TableName,Item:item,ConditionExpression:'attribute_not_exists(#pk)',ExpressionAttributeNames:{'#pk':'pk'}},signal);signal.throwIfAborted();}
 catch(error){if((error as Error)?.name!=='ConditionalCheckFailedException')throw error;status='CONCURRENT_IDENTICAL';}
 confirm(await read());return{status,digest:item.digest,writes:1,launchAuthorized:false};
}
