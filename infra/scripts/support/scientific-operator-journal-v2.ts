import {open,readFile,lstat} from 'node:fs/promises';import {join,isAbsolute} from 'node:path';
import {scientificOperatorPhasesV2,type ScientificOperatorPhaseV2,type ScientificOperatorJournalV2} from '../../lib/scientific-operator-sequence-v2.js';

/** Local persistent guard, no replacement for cloud conditional writes. No
 * deletion/reset/repair API. Directory is host-owned; records contain hashes,
 * campaign and phase only, never account IDs, credentials or callback tokens. */
export class ScientificOperatorFileJournalV2 implements ScientificOperatorJournalV2 {
 constructor(private readonly directory:string,readonly campaign:string,readonly planHash:string){
  if(!isAbsolute(directory)||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(campaign)||!/^sha256:[a-f0-9]{64}$/.test(planHash))throw Error('invalid journal identity');
 }
 private async guard(phase:ScientificOperatorPhaseV2){
  if(!scientificOperatorPhasesV2.includes(phase))throw Error('invalid operator phase');
  const s=await lstat(this.directory);if(!s.isDirectory()||s.isSymbolicLink())throw Error('invalid journal directory');
 }
 private path(phase:ScientificOperatorPhaseV2,kind:'intent'|'ack'){return join(this.directory,`${this.campaign}.${phase}.${kind}.json`);}
 private async read(phase:ScientificOperatorPhaseV2,kind:'intent'|'ack'){
  try{
   const path=this.path(phase,kind),s=await lstat(path);
   if(!s.isFile()||s.isSymbolicLink()||s.size>1024)throw Error('uncertain journal');
   const r=JSON.parse(await readFile(path,'utf8'));
   if(Object.keys(r).sort().join(',')!=='campaign,kind,phase,planHash,schema,time'||r.schema!=='14B.operator-journal.1'||r.campaign!==this.campaign||r.phase!==phase||r.kind!==kind||r.planHash!==this.planHash||!Number.isSafeInteger(r.time)||r.time<0)throw Error('uncertain journal');
   return r;
  }catch(e:any){if(e.code==='ENOENT')return undefined;throw Error('uncertain journal; reconcile without retry');}
 }
 async status(phase:ScientificOperatorPhaseV2){
  await this.guard(phase);const intent=await this.read(phase,'intent'),ack=await this.read(phase,'ack');
  if(ack&&(!intent||ack.time<intent.time))throw Error('orphan or reversed acknowledgement');
  return ack?'verified' as const:intent?'pending' as const:'absent' as const;
 }
 private async write(phase:ScientificOperatorPhaseV2,kind:'intent'|'ack',time:number){
  await this.guard(phase);if(!Number.isSafeInteger(time)||time<0)throw Error('invalid journal time');
  const f=await open(this.path(phase,kind),'wx',0o600);
  try{await f.writeFile(JSON.stringify({schema:'14B.operator-journal.1',campaign:this.campaign,planHash:this.planHash,phase,kind,time}));await f.sync();}finally{await f.close();}
 }
 async claim(phase:ScientificOperatorPhaseV2,now:number){
  if(await this.status(phase)!=='absent')throw Error('existing operator intent');
  const index=scientificOperatorPhasesV2.indexOf(phase);
  for(const prior of scientificOperatorPhasesV2.slice(0,index))if(await this.status(prior)!=='verified')throw Error('prior phase unverified');
  await this.write(phase,'intent',now);
 }
 async acknowledge(phase:ScientificOperatorPhaseV2,now:number){
  if(await this.status(phase)!=='pending')throw Error('no pending operator intent');
  const intent=await this.read(phase,'intent');if(now<intent.time)throw Error('reversed journal clock');
  await this.write(phase,'ack',now);
 }
}
