/** Trusted deployment pins, never taken from an invocation or worker payload.
 * Absent pins preserve the historical envelope-capable finalizer2/companion1.
 * A new campaign must supply both numeric versions explicitly. */
export interface ScientificCompletionPinsV2 {finalizerArn:string;companionVersionArn:string;}
export function scientificCompletionPinsV2(account:string,input?:ScientificCompletionPinsV2):ScientificCompletionPinsV2 {
 if(!/^[0-9]{12}$/.test(account))throw Error('invalid completion owner');
 const p=input===undefined?{
  finalizerArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:2`,
  companionVersionArn:`arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-finalizer-companion:1`
 }:input;
 if(!p||Object.keys(p).sort().join(',')!=='companionVersionArn,finalizerArn'
  ||!new RegExp(`^arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-scientific-finalizer:([1-9][0-9]*)$`).test(p.finalizerArn)
  ||!new RegExp(`^arn:aws:states:us-east-1:${account}:stateMachine:adaptive-rho-dev-scientific-finalizer-companion:[1-9][0-9]*$`).test(p.companionVersionArn)
  ||BigInt(p.finalizerArn.split(':').at(-1)!)<2n)throw Error('invalid immutable completion pins');
 return {...p};
}
