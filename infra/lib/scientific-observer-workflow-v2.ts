/** Local STANDARD observation topology. Only one externally admitted execution
 * may own a stage; this definition alone does not enforce cross-execution cost.
 * Payload contains callback capability: logging OFF and restricted history are
 * mandatory deployment gates. No worker launch or automatic retry. */
export function scientificObserverWorkflowV2(observerArn:string){
 const m=/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-scientific-observer:([1-9][0-9]*)$/.exec(observerArn);
 if(!m)throw Error('qualified observer version required');
 const expr=(s:string)=>`{% ${s} %}`;
 const canCall='$states.input.attempt < 64 and $states.input.request.parentDeadline - $floor($millis()/1000) >= 270 and $states.input.request.campaignDeadline - $floor($millis()/1000) >= 270';
 const guard=`($assert($type($states.context.Execution.Id) = "string", "Missing execution context"); `+
 '$assert($not($exists($states.context.Execution.RedriveCount)) or $states.context.Execution.RedriveCount = 0, "Redrive prohibited"); '+
 '$assert($states.context.State.RetryCount = 0, "Retry prohibited"); '+
 `$assert(${canCall}, "Observation bound exceeded"); ${JSON.stringify(observerArn)})`;
 return {QueryLanguage:'JSONata',StartAt:'Initialize',TimeoutSeconds:660,States:{
  Initialize:{Type:'Pass',Output:expr('{"request": $states.input, "attempt": 0}'),Next:'Check'},
  Check:{Type:'Choice',Choices:[{Condition:expr(canCall),Next:'Observe'}],Default:'Unconfirmed'},
  Observe:{Type:'Task',Resource:'arn:aws:states:::lambda:invoke',TimeoutSeconds:30,
   // status belongs to workflow routing state, not the strict Lambda event.
   // Explicit projection is required after PENDING -> Wait -> Observe loops.
   Arguments:{FunctionName:expr(guard),InvocationType:'RequestResponse',Payload:expr('{"request":$states.input.request,"attempt":$states.input.attempt}')},
   Output:expr(`($assert($states.result.ExecutedVersion = "${m[1]}", "Observer version mismatch"); `+
    '$assert($states.result.Payload.status in ["PENDING", "STARTED"], "Unconfirmed observer response"); '+
    '{"request": $states.input.request, "attempt": $states.input.attempt + 1, "status": $states.result.Payload.status})'),
   Next:'Result',Catch:[{ErrorEquals:['States.ALL'],Output:{confirmed:false},Next:'Unconfirmed'}]},
  Result:{Type:'Choice',Choices:[{Condition:expr('$states.input.status = "STARTED"'),Next:'HandedOff'}],Default:'Wait'},
  Wait:{Type:'Wait',Seconds:10,Next:'Check'},
  HandedOff:{Type:'Pass',Output:{handoff_started:true},End:true},
  Unconfirmed:{Type:'Fail',Error:'ObservationUnconfirmed',Cause:'Reconcile durable state; no automatic retry'}
 }};
}
