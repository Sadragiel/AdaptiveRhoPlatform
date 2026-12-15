import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';

export const adaptiveEquationSources=[
  'scripts/adaptive_result_equation.py','adaptive_rho/__init__.py',
  'adaptive_rho/adaptive_result_equation.py','adaptive_rho/scientific_semantic_validator_v2.py',
] as const;
export interface AdaptiveEquation {
  schemaVersion:'14B.adaptive-equation.1';inputHash:string;resultHash:string;contextId:string;
  datasetSplit:'train'|'validation'|'test';regime:'bounded-weierstrass-pq4096';
  equationVerified:boolean;discreteLog:string|null;
}
export interface AdaptiveEquationVerifier {
  readonly sourceHash:string;
  verify(input:Uint8Array,result:Uint8Array,signal:AbortSignal):Promise<AdaptiveEquation>;
}

/** Independent Python arithmetic, bounded private stdin/stdout, no inherited AWS
 * or PYTHONPATH. Source pins are not a replacement for a deployed image digest. */
export function adaptiveEquationProcess(config:{python:string;root:string;pins:Readonly<Record<string,string>>}):AdaptiveEquationVerifier {
  config={...config,pins:{...config.pins}};
  if(!isAbsolute(config.python)||!isAbsolute(config.root)||
    Object.keys(config.pins).sort().join('|')!==[...adaptiveEquationSources].sort().join('|')||
    Object.values(config.pins).some(h=>!/^sha256:[a-f0-9]{64}$/.test(h)||h.length!==71))throw Error('invalid equation runtime pins');
  const sourceHash=contentHash(Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(config.pins).sort()))));
  return {sourceHash,verify:async(input,result,signal)=>{
    signal.throwIfAborted();
    if(input.byteLength>12*1048576||result.byteLength>5*1048576)throw Error('equation input limit');
    for(const name of adaptiveEquationSources)
      if(contentHash(await readFile(join(config.root,name)))!==config.pins[name])throw Error('equation source pin mismatch');
    const payload=JSON.stringify({input:Buffer.from(input).toString('base64'),result:Buffer.from(result).toString('base64')});
    signal.throwIfAborted();
    return new Promise<AdaptiveEquation>((resolve,reject)=>{
      const env:NodeJS.ProcessEnv={};
      for(const key of ['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','PATH'])if(process.env[key])env[key]=process.env[key];
      const child=spawn(config.python,['-I','-S','-B',join(config.root,adaptiveEquationSources[0])],
        {cwd:config.root,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
      let failure:Error|undefined,bytes=0,errors=0;const chunks:Buffer[]=[];
      const fail=(message:string)=>{failure??=Error(message);child.kill('SIGKILL');};
      const abort=()=>fail('adaptive equation cancelled');
      const timer=setTimeout(()=>fail('adaptive equation timeout'),15000);
      signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
      child.stdout.on('data',(b:Buffer)=>{bytes+=b.length;if(bytes>8192)fail('adaptive equation output limit');else chunks.push(b);});
      child.stderr.on('data',(b:Buffer)=>{errors+=b.length;if(errors>8192)fail('adaptive equation error limit');});
      child.on('error',()=>fail('adaptive equation spawn failed'));
      child.stdin.on('error',()=>fail('adaptive equation input rejected'));
      child.on('close',code=>{
        clearTimeout(timer);signal.removeEventListener('abort',abort);
        if(failure||code!==0){reject(failure??Error('adaptive equation rejected'));return;}
        try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(Error('adaptive equation output malformed'));}
      });
      child.stdin.end(payload);
    });
  }};
}
