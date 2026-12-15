/** Guard is evaluated in the service Task itself, not a preceding Choice which
 * redrive could bypass. AWS-owned context only; payload cannot reset counters.
 * This fragment still requires a conditional reservation as its only entry path.
 */
export function finalizerInvokeStateV2(functionArn:string) {
 const match=/^arn:aws:lambda:us-east-1:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]*)$/.exec(functionArn);
 if(!match)throw Error('qualified finalizer version required');
 const guard=`($assert($type($states.context.Execution.Id) = "string", "Missing execution context"); `+
  `$assert($not($exists($states.context.Execution.RedriveCount)) or $states.context.Execution.RedriveCount = 0, "Redrive prohibited"); `+
  `$assert($states.context.State.RetryCount = 0, "Retry prohibited"); ${JSON.stringify(functionArn)})`;
 return {Type:'Task',QueryLanguage:'JSONata',Resource:'arn:aws:states:::lambda:invoke',TimeoutSeconds:180,
  Arguments:{FunctionName:`{% ${guard} %}`,InvocationType:'RequestResponse',Payload:'{% $states.input.envelope %}'},
  Output:`{% ($assert($states.result.ExecutedVersion = ${JSON.stringify(match[1])}, "Version mismatch"); `+
   `$assert($states.result.Payload.request_hash = $states.input.envelope.request_hash and `+
   `$states.result.Payload.schema_version = "2.0.0" and $states.result.Payload.outcome = "completed", "Unconfirmed response"); `+
   `{"completed": true, "request_hash": $states.result.Payload.request_hash}) %}`,
  End:true};
}
