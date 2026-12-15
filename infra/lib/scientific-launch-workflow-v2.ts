/** Six externally admitted executions, no retry/redrive. Only execution stage
 * uses a second partition and bounded collector polling. Input never picks ARN. */
export function scientificLaunchWorkflowV2(controllerArn:string){
 const m=/^arn:aws:lambda:us-east-1:[0-9]{12}:function:adaptive-rho-dev-scientific-controller:([1-9][0-9]*)$/.exec(controllerArn);
 if(!m)throw Error('qualified scientific controller required');
 const expr=(s:string)=>`{% ${s} %}`;
 const guard=`($assert($not($exists($states.context.Execution.RedriveCount)) or $states.context.Execution.RedriveCount = 0,"Redrive prohibited"); $assert($states.context.State.RetryCount = 0,"Retry prohibited"); $assert($states.input.request.parentDeadline - $floor($millis()/1000) >= 335,"Stage deadline"); ${JSON.stringify(controllerArn)})`;
 const task=(operation:string,index:number|undefined,next:string)=>({Type:'Task',Resource:'arn:aws:states:::lambda:invoke',TimeoutSeconds:65,
  Arguments:{FunctionName:expr(guard),InvocationType:'RequestResponse',Payload:expr(`{"request":$states.input.request,"operation":"${operation}","index":${index===undefined?'$states.input.poll':index},"launchExecutionArn":$states.context.Execution.Id}`)},
   Output:expr(`($assert($states.result.ExecutedVersion = "${m[1]}","Controller version mismatch"); $assert($states.result.Payload.status in ${operation==='launch'?'["LAUNCHED"]':'["PENDING","PUBLISHED"]'},"Controller result"); {"request":$states.input.request,"poll":$states.input.poll,"status":$states.result.Payload.status})`),
  Next:next,Catch:[{ErrorEquals:['States.ALL'],Output:{confirmed:false},Next:'Unconfirmed'}]});
 return {QueryLanguage:'JSONata',StartAt:'Initialize',TimeoutSeconds:630,States:{
  Initialize:{Type:'Pass',Output:expr('{"request":$states.input,"poll":0}'),Next:'LaunchFirst'},
  LaunchFirst:task('launch',0,'Stage'),
  Stage:{Type:'Choice',Choices:[{Condition:expr('$states.input.request.stage = "execution"'),Next:'LaunchSecond'}],Default:'Launched'},
  LaunchSecond:task('launch',1,'CheckCollection'),
  CheckCollection:{Type:'Choice',Choices:[{Condition:expr('$states.input.poll < 48 and $states.input.request.parentDeadline - $floor($millis()/1000) >= 335'),Next:'Collect'}],Default:'Unconfirmed'},
  Collect:task('collect',undefined,'Collected'),
  Collected:{Type:'Choice',Choices:[{Condition:expr('$states.input.status = "PUBLISHED"'),Next:'Launched'}],Default:'Increment'},
  Increment:{Type:'Pass',Output:expr('{"request":$states.input.request,"poll":$states.input.poll+1}'),Next:'Wait'},
  Wait:{Type:'Wait',Seconds:10,Next:'CheckCollection'},
  Launched:{Type:'Succeed'},
  Unconfirmed:{Type:'Fail',Error:'ScientificLaunchUnconfirmed',Cause:'Reconcile durable state; no automatic retry'}
 }};
}
