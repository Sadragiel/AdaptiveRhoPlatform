import assert from 'node:assert/strict';

/** DescribeTasks only guarantees stopped-task visibility for at least one hour.
 * A delayed read may report MISSING. This is NOT proof of a successful exit.
 * Keep that evidence gap separate from current idle/ledger/artifact checks.
 * https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DescribeTasks.html */
export function inspectScientificTerminalTaskReadV2(response:any,taskArn:string,allowUnavailable=false){
 assert(Array.isArray(response.tasks)&&Array.isArray(response.failures),'malformed ECS task response');
 if(response.failures.length){
  assert(allowUnavailable&&response.tasks.length===0&&response.failures.length===1
   &&response.failures[0].arn===taskArn&&response.failures[0].reason==='MISSING','task inspection failure');
  return {taskArn,terminalExitVerified:false,visibility:'MISSING' as const};
 }
 assert.equal(response.tasks.length,1);const task=response.tasks[0];
 assert.equal(task.taskArn,taskArn);assert.equal(task.lastStatus,'STOPPED');
 assert(Array.isArray(task.containers)&&task.containers.length>0,'missing containers');
 for(const container of task.containers)assert.equal(container.exitCode,0,'unsuccessful container exit');
 return {taskArn,terminalExitVerified:true,visibility:'AVAILABLE' as const,lastStatus:task.lastStatus,containers:task.containers.map((c:any)=>({name:c.name,exitCode:c.exitCode}))};
}

export function allowDelayedTerminalTaskReadV2(mode:string,stopDate:Date|undefined,nowMs:number){
 return mode==='status'&&stopDate instanceof Date&&Number.isFinite(stopDate.getTime())&&nowMs-stopDate.getTime()>=3600000;
}
