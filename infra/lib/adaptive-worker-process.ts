import {spawn} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';
import type {ProcessSpec} from './scientific-worker.js';

export type ProgressSink = (canonical:string, signal:AbortSignal)=>Promise<void>;
export class AdaptiveProgressRejected extends Error {
  constructor(readonly reason:'scope'|'sequence'|'time'|'counters',readonly field?:'identity'|'clock'|'queue'|'duration'|'integers'|'sequence-final') {
    super('adaptive progress rejected: '+reason+(field?':'+field:''));
  }
}

/** Private child pipe, NOT authenticated cloud ingress. The trusted sink must
 * durably accept the exact report before returning. No automatic retries. */
export async function runAdaptiveWorkerProcess(spec:ProcessSpec, publish:ProgressSink):Promise<string> {
  if(!isAbsolute(spec.executable)||!isAbsolute(spec.cwd)||!Number.isSafeInteger(spec.timeoutMilliseconds)||
    spec.timeoutMilliseconds<1||spec.timeoutMilliseconds>600000)throw Error('invalid adaptive worker process');
  spec.signal.throwIfAborted();
  const env:NodeJS.ProcessEnv={DOTNET_NOLOGO:'1',DOTNET_CLI_TELEMETRY_OPTOUT:'1',HOME:spec.cwd};
  for(const key of ['PATH','SystemRoot','WINDIR','TEMP','TMP','TMPDIR','DOTNET_ROOT'])if(process.env[key])env[key]=process.env[key];
  if(spec.args.includes('run-adaptive')&&spec.args.at(-1)==='aws'){
    const uri=process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
    if(!uri||!/^\/v2\/credentials\/[a-f0-9-]+$/.test(uri)||/[\r\n]/.test(uri))throw Error('adaptive task credentials absent');
    env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI=uri;env.AWS_REGION='us-east-1';
  }
  return new Promise<string>((resolve,reject)=>{
    const child=spawn(spec.executable,spec.args,{cwd:spec.cwd,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    const abort=new AbortController();let failure:Error|undefined,pending=Buffer.alloc(0),total=0,stderr=0,frames=0;
    let chain=Promise.resolve(),summary:string|undefined;
    const fail=(reason:string)=>{failure??=Error(reason);abort.abort();child.kill('SIGKILL');};
    const stop=()=>fail('adaptive worker cancelled');
    const timer=setTimeout(()=>fail('adaptive worker timeout'),spec.timeoutMilliseconds);
    spec.signal.addEventListener('abort',stop,{once:true});if(spec.signal.aborted)stop();
    // Even a defective sink that ignores AbortSignal cannot hang process cleanup.
    const aborted=new Promise<never>((_,rej)=>abort.signal.addEventListener('abort',()=>rej(Error('adaptive progress cancelled')),{once:true}));
    void aborted.catch(()=>{});
    const line=async(bytes:Buffer)=>{
      if(failure)throw failure;
      const text=bytes.toString('utf8').replace(/\r$/,'');
      if(text.startsWith('ADAPTIVE_PROGRESS ')){
        if(summary!==undefined||++frames>128)throw Error('adaptive progress ordering/limit');
        const payload=text.slice(18);
        if(!payload||Buffer.byteLength(payload)>8192)throw Error('adaptive progress frame size');
        await Promise.race([publish(payload,abort.signal),aborted]);
        if(failure)throw failure;
        child.stdin.write(`ACK ${contentHash(Buffer.from(payload))}\n`);
      }else{
        if(summary!==undefined||frames===0||!text.startsWith('{'))throw Error('unexpected adaptive worker output');
        JSON.parse(text);summary=text;
      }
    };
    child.stdout.on('data',(data:Buffer)=>{
      total+=data.length;
      if(total>1200000){fail('adaptive worker output limit');return;}
      pending=Buffer.concat([pending,data]);
      for(let end;(end=pending.indexOf(10))>=0;){
        const bytes=pending.subarray(0,end);pending=pending.subarray(end+1);
        if(bytes.length>16384){fail('adaptive worker line limit');return;}
        chain=chain.then(()=>line(bytes)).catch(error=>{fail(error instanceof AdaptiveProgressRejected
          ? 'adaptive progress rejected: '+error.reason+(error.field?':'+error.field:'') : 'adaptive progress sink or protocol failed');});
      }
      if(pending.length>16384)fail('adaptive worker line limit');
    });
    child.stderr.on('data',(b:Buffer)=>{stderr+=b.length;if(stderr>65536)fail('adaptive worker stderr limit');});
    child.on('error',()=>fail('adaptive worker spawn failed'));
    child.stdin.on('error',()=>fail('adaptive worker acknowledgement failed'));
    child.on('close',async code=>{
      await chain;clearTimeout(timer);spec.signal.removeEventListener('abort',stop);
      if(failure||code!==0||pending.length||summary===undefined)reject(failure??Error('adaptive worker exited without complete output'));
      else resolve(summary);
    });
  });
}
