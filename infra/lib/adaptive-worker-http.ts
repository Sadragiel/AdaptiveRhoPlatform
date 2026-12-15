import type {AdaptiveInput} from './adaptive-task-lifecycle.js';
import {adaptiveProgressAcknowledgement,bindAdaptiveResultLocator} from './adaptive-result-publication.js';
import {SignatureV4} from '@smithy/signature-v4';
import {Hash} from '@smithy/core/serde';
import {fromContainerMetadata} from '@smithy/credential-provider-imds';
import type {AwsCredentialIdentity, AwsCredentialIdentityProvider} from '@smithy/types';
import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveDispatch, type AdaptiveTaskDispatch} from './adaptive-task-lifecycle.js';
import {adaptiveReadyProbes,adaptiveFixedWorkerGuards,adaptiveGatewayRequestTimeoutMilliseconds} from './adaptive-worker-limits.js';

const exact=(o:any,keys:string[])=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).sort().join('|')!==keys.sort().join('|'))throw Error('unexpected adaptive transport fields');};
export interface AdaptiveWorkerAddress {url:string;campaign:string;token:string;dispatchHash:string}
export interface AdaptiveBootstrap {schemaVersion:'14B.adaptive-bootstrap.1';dispatch:string;session:string;taskId:string;maximumSamples:number;progressIntervalMilliseconds:number}

/** Only the ECS task-role provider; never the default operator/profile chain.
 * Recheck the environment on refresh. Do not extend expired credentials. */
export function adaptiveTaskCredentials(env:NodeJS.ProcessEnv=process.env,
  load:AwsCredentialIdentityProvider=fromContainerMetadata({timeout:1000,maxRetries:0}),clock=()=>Date.now()):AwsCredentialIdentityProvider {
  const uri=env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
  const check=()=>{
    if(!uri||!/^\/v2\/credentials\/[a-f0-9-]{1,128}$/.test(uri)||/[\r\n]/.test(uri)||env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI!==uri||
      ['AWS_CONTAINER_CREDENTIALS_FULL_URI','AWS_CONTAINER_AUTHORIZATION_TOKEN','AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE',
       'AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','AWS_SESSION_TOKEN','AWS_PROFILE','AWS_WEB_IDENTITY_TOKEN_FILE','AWS_ROLE_ARN'].some(k=>env[k]))
      throw Error('adaptive worker requires isolated ECS task credentials');
  };
  check();let cached:AwsCredentialIdentity|undefined,pending:Promise<AwsCredentialIdentity>|undefined;
  return async()=>{
    check();if(cached?.expiration&&cached.expiration.getTime()>clock()+60000)return {...cached};
    pending??=load().then(c=>{
      check();if(!c.accessKeyId||!c.secretAccessKey||!c.sessionToken||!c.expiration||!Number.isFinite(c.expiration.getTime())||c.expiration.getTime()<=clock()+5000)
        throw Error('adaptive task credentials expired or incomplete');
      cached={...c};return cached;
    }).finally(()=>{pending=undefined;});
    return {...await pending};
  };
}

/** A bounded operation that cannot start a later send after the caller timed out. */
export async function adaptiveBounded<T>(signal:AbortSignal,milliseconds:number,run:(signal:AbortSignal)=>Promise<T>):Promise<T> {
  signal.throwIfAborted();const controller=new AbortController(),stop=()=>controller.abort();
  signal.addEventListener('abort',stop,{once:true});const timer=setTimeout(stop,milliseconds);
  let abort!:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{abort=()=>reject(Error('adaptive transport cancelled or timed out'));controller.signal.addEventListener('abort',abort,{once:true});});
  try{return await Promise.race([run(controller.signal),cancelled]);}
  finally{clearTimeout(timer);signal.removeEventListener('abort',stop);controller.signal.removeEventListener('abort',abort);controller.abort();}
}

/** Production transport: one signed POST, no redirect and no retry (including
 * bootstrap/ambiguous acknowledgements). Injectable fetch is a LOCAL test port. */
export class AdaptiveWorkerHttp {
  private readonly signer:SignatureV4;private readonly address:AdaptiveWorkerAddress;
  private bootstrapped=false;private dispatch?:AdaptiveTaskDispatch;
  private counts={ready:0,bootstrap:0,guard:0,progress:0};private maximumSamples=0;private denied=false;
  constructor(address:AdaptiveWorkerAddress,credentials:AwsCredentialIdentityProvider,
    private readonly send:typeof fetch=fetch,private readonly clock=()=>Date.now()) {
    exact(address,['url','campaign','token','dispatchHash']);this.address={...address};
    if(!/^https:\/\/[a-z0-9]{1,64}\.lambda-url\.us-east-1\.on\.aws\/$/.test(address.url)||/[\r\n]/.test(address.url)||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(address.campaign)||/[\r\n]/.test(address.campaign)||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(address.token)||address.token.length!==36||
      !/^sha256:[a-f0-9]{64}$/.test(address.dispatchHash)||address.dispatchHash.length!==71)throw Error('unreviewed adaptive gateway address');
    this.signer=new SignatureV4({credentials,region:'us-east-1',service:'lambda',sha256:Hash.bind(null,'sha256')});
  }
  private async post(operation:'ready'|'bootstrap'|'guard'|'progress',signal:AbortSignal,canonical?:string,result?:AdaptiveInput) {
    signal.throwIfAborted();if(this.denied)throw Error('adaptive transport stopped after AccessDenied');
    if(!['ready','bootstrap'].includes(operation)&&(!this.dispatch||this.clock()>=this.dispatch.deadline*1000))throw Error('adaptive bootstrap absent or deadline elapsed');
    if(operation==='progress'&&(typeof canonical!=='string'||Buffer.byteLength(canonical)>8192))throw Error('invalid adaptive progress payload');
    const cap={ready:adaptiveReadyProbes,bootstrap:1,guard:this.maximumSamples+adaptiveFixedWorkerGuards,progress:this.maximumSamples}[operation];
    if(this.counts[operation]>=cap)throw Error('adaptive transport request allowance exhausted');
    this.counts[operation]++; // Count attempts before awaiting credentials or a lost reply; never refund.
    const a=this.address,body=JSON.stringify({schemaVersion:operation==='ready'?'14B.adaptive-readiness-request.1':'14B.adaptive-gateway-request.1',campaign:a.campaign,token:a.token,dispatchHash:a.dispatchHash,operation,
      ...(operation==='progress'?{canonical,...(result?{result}:{})}: {})});
    return adaptiveBounded(signal,adaptiveGatewayRequestTimeoutMilliseconds,async bounded=>{
      const signed=await this.signer.sign({method:'POST',protocol:'https:',hostname:new URL(a.url).hostname,path:'/',
        headers:{host:new URL(a.url).hostname,'content-type':'application/json','x-amz-content-sha256':contentHash(Buffer.from(body)).slice(7)},body},
        {signingDate:new Date(this.clock())});
      bounded.throwIfAborted();
      const response=await this.send(a.url,{method:'POST',headers:signed.headers,body,signal:bounded,redirect:'manual'});
      if(response.status!==200||response.redirected||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??'')){
        await response.body?.cancel();const e=Error(response.status===403?'adaptive gateway AccessDenied':'adaptive gateway HTTP failure');
        if(response.status===403){this.denied=true;e.name='AccessDenied';}throw e;
      }
      const maximum=1024*1024,length=response.headers.get('content-length');
      if(length!==null&&(!/^[0-9]+$/.test(length)||Number(length)>maximum)){await response.body?.cancel();throw Error('adaptive response oversized');}
      if(!response.body)throw Error('adaptive response missing');
      const reader=response.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
      try{for(;;){bounded.throwIfAborted();const next=await reader.read();if(next.done)break;
        bytes+=next.value.length;if(bytes>maximum)throw Error('adaptive response oversized');chunks.push(next.value);
      }}finally{await reader.cancel();reader.releaseLock();}
      bounded.throwIfAborted();const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
      if(value?.schemaVersion!==(operation==='ready'?'14B.adaptive-readiness-response.1':'14B.adaptive-gateway-response.1'))throw Error('adaptive response schema mismatch');return value;
    });
  }
  async ready(signal:AbortSignal):Promise<boolean> {
    if(this.bootstrapped)throw Error('adaptive readiness is pre-bootstrap only');
    const r=await this.post('ready',signal);exact(r,['schemaVersion','ready','dispatchHash','deadline']);
    if(typeof r.ready!=='boolean'||r.dispatchHash!==this.address.dispatchHash||!Number.isSafeInteger(r.deadline)||
      r.deadline*1000<=this.clock()||r.deadline*1000>this.clock()+602000)throw Error('adaptive readiness scope mismatch');
    return r.ready;
  }
  async bootstrap(signal:AbortSignal):Promise<AdaptiveBootstrap> {
    if(this.bootstrapped)throw Error('adaptive bootstrap is single-attempt');this.bootstrapped=true;
    const response=await this.post('bootstrap',signal);exact(response,['schemaVersion','bootstrap']);
    if(typeof response.bootstrap!=='string'||Buffer.byteLength(response.bootstrap)>300000)throw Error('invalid adaptive bootstrap');
    const b=JSON.parse(response.bootstrap) as AdaptiveBootstrap;
    exact(b,['schemaVersion','dispatch','session','taskId','maximumSamples','progressIntervalMilliseconds']);
    const d=parseAdaptiveDispatch(b.dispatch),a=this.address;
    if(JSON.stringify(b)!==response.bootstrap||b.schemaVersion!=='14B.adaptive-bootstrap.1'||contentHash(Buffer.from(b.dispatch))!==a.dispatchHash||
      d.campaign!==a.campaign||d.token!==a.token||this.clock()>=d.deadline*1000||
      typeof b.session!=='string'||Buffer.byteLength(b.session)>262144||typeof b.taskId!=='string'||
      !b.taskId.startsWith(d.runtime.cluster.replace(':cluster/',':task/')+'/')||b.taskId.length!==99||!/\/[a-f0-9]{32}$/.test(b.taskId)||/[\r\n]/.test(b.taskId)||
      !Number.isSafeInteger(b.maximumSamples)||b.maximumSamples<2||b.maximumSamples>128||
      !Number.isSafeInteger(b.progressIntervalMilliseconds)||b.progressIntervalMilliseconds<100||b.progressIntervalMilliseconds>60000)
      throw Error('adaptive bootstrap scope mismatch');
    const session=JSON.parse(b.session);
    if(!session||typeof session!=='object'||Array.isArray(session)||JSON.stringify(session)!==b.session)throw Error('invalid adaptive bootstrap session JSON');
    this.dispatch=d;this.maximumSamples=b.maximumSamples;return b;
  }
  async guard(signal:AbortSignal):Promise<void> {
    const r=await this.post('guard',signal);exact(r,['schemaVersion','dispatchHash','deadline']);
    if(r.dispatchHash!==this.address.dispatchHash||r.deadline!==this.dispatch!.deadline)throw Error('adaptive guard scope mismatch');
  }
  async publish(canonical:string,signal:AbortSignal,result?:AdaptiveInput):Promise<void> {
    const locator=result===undefined?undefined:bindAdaptiveResultLocator(this.dispatch!,result);
    const r=await this.post('progress',signal,canonical,locator);exact(r,['schemaVersion','acknowledgedHash']);
    if(r.acknowledgedHash!==adaptiveProgressAcknowledgement(canonical,locator))throw Error('adaptive acknowledgement mismatch');
  }
}
