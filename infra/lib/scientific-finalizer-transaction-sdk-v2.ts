import {finalizerReservationV2,type FinalizerDispatchRequestV2} from './scientific-finalizer-dispatch-v2.js';

/** Low-level DynamoDB SDK shape required by Step Functions SDK integration.
 * Does not invoke AWS or produce an executable workflow. Scope comes from the
 * same trusted reservation builder as the existing direct caller.
 */
export function finalizerTransactionSdkV2(request:FinalizerDispatchRequestV2,now:number) {
 const input=finalizerReservationV2('adaptive-rho-dev-control-metadata',request,now);
 const attributes=(record:Record<string,unknown>)=>Object.fromEntries(Object.entries(record).map(([key,value])=>{
  if(typeof value==='string')return [key,{S:value}];
  if(typeof value==='boolean')return [key,{BOOL:value}];
  if(typeof value==='number'&&Number.isSafeInteger(value))return [key,{N:String(value)}];
  throw Error('unsupported reservation attribute');
 }));
 return {TransactItems:input.TransactItems.map(entry=>{
  const kind=Object.keys(entry)[0],operation=structuredClone(entry[kind]);
  for(const field of ['Key','Item','ExpressionAttributeValues'])if(operation[field])operation[field]=attributes(operation[field]);
  return {[kind]:operation};
 })};
}
