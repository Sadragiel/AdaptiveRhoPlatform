import { InterruptionNotReady } from './interruption-aws.js';
import { interruptionOutcome, MonitorView } from './interruption-outcome.js';
export interface ReadyMonitorSnapshot extends MonitorView { deadline:number; intentExists:boolean }
export interface ReadyMonitorPorts {
  snapshot():Promise<ReadyMonitorSnapshot>;
  inject():Promise<string>;
  cleanup():Promise<unknown>;
  finish(snapshot:ReadyMonitorSnapshot):Promise<void>;
  sleep():Promise<void>;
}
/** No submission/retry. Resume is monitor/cleanup only, never a fresh injection.
 * Only an actually consumed intent ends readiness polling. All other errors propagate.
 */
export async function monitorReady(p:ReadyMonitorPorts,clock:()=>number,resume=false) {
  let consumed=resume,cleaned=false;
  for(let count=0;count<220;count++) {
    const s=await p.snapshot();
    if(s.intentExists)consumed=true;
    if(interruptionOutcome(s)!=='pending'){await p.finish(s);return;}
    if(clock()>s.deadline+180)throw new Error('Closure not confirmed; read-only reconciliation required');
    if(clock()>=s.deadline || (s.status!=='RUNNING'&&s.status!=='SUCCEEDED')) {
      if(!cleaned){cleaned=true;await p.cleanup();}
    }else if(!consumed&&s.status==='RUNNING'&&s.starts===2) {
      try {const result=await p.inject();if(result==='already-claimed'||result==='stop-requested')consumed=true;}
      catch(e){if(!(e instanceof InterruptionNotReady))throw e;}
    }
    await p.sleep();
  }
  throw new Error('Monitor bound reached; no resubmission');
}
