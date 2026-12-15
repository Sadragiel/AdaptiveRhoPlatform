import assert from 'node:assert/strict';
import {mkdirSync,openSync,writeSync,fsyncSync,closeSync,existsSync,lstatSync,readFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {technicalE2eCombinedStepsV2,type TechnicalE2eCombinedJournalV2,
  type TechnicalE2eCombinedStepV2} from '../../lib/technical-e2e-combined-v2.js';

export class TechnicalE2eCombinedFileJournal implements TechnicalE2eCombinedJournalV2 {
  constructor(private readonly directory:string,readonly packetHash:string){
    assert(isAbsolute(directory));assert.match(packetHash,/^sha256:[a-f0-9]{64}$/);
    mkdirSync(directory,{recursive:true});const info=lstatSync(directory);
    assert(info.isDirectory()&&!info.isSymbolicLink());
  }
  private file(step:TechnicalE2eCombinedStepV2,kind:'intent'|'ack'){
    assert(technicalE2eCombinedStepsV2.includes(step));return join(this.directory,`${step}.${kind}.json`);
  }
  private read(step:TechnicalE2eCombinedStepV2,kind:'intent'|'ack'){
    const path=this.file(step,kind);if(!existsSync(path))return undefined;
    const info=lstatSync(path);assert(info.isFile()&&!info.isSymbolicLink()&&info.size<=2048,'invalid combined journal file');
    const raw=readFileSync(path,'utf8'),value=JSON.parse(raw);
    assert.equal(JSON.stringify(value)+'\n',raw,'noncanonical combined journal');
    assert.equal(value.schemaVersion,'14B.technical-e2e-combined-journal.1');
    assert.equal(value.packetHash,this.packetHash);assert.equal(value.step,step);assert.equal(value.kind,kind);
    assert(Number.isSafeInteger(value.at)&&value.at>=0);
    if(kind==='ack')assert.match(value.evidenceHash,/^sha256:[a-f0-9]{64}$/);
    return value;
  }
  async status(step:TechnicalE2eCombinedStepV2){
    const intent=this.read(step,'intent'),ack=this.read(step,'ack');
    if(ack&&(!intent||ack.at<intent.at))throw Error('orphan combined acknowledgement');
    return ack?'verified' as const:intent?'pending' as const:'absent' as const;
  }
  async evidence(step:TechnicalE2eCombinedStepV2){return this.read(step,'ack')?.evidenceHash;}
  private write(step:TechnicalE2eCombinedStepV2,kind:'intent'|'ack',at:number,evidenceHash?:string){
    assert(Number.isSafeInteger(at)&&at>=0);if(evidenceHash)assert.match(evidenceHash,/^sha256:[a-f0-9]{64}$/);
    const value={schemaVersion:'14B.technical-e2e-combined-journal.1',packetHash:this.packetHash,step,kind,at,
      ...(evidenceHash?{evidenceHash}:{})},raw=JSON.stringify(value)+'\n',fd=openSync(this.file(step,kind),'wx',0o600);
    try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
  }
  async claim(step:TechnicalE2eCombinedStepV2,now:number){
    assert.equal(await this.status(step),'absent');const index=technicalE2eCombinedStepsV2.indexOf(step);
    for(const prior of technicalE2eCombinedStepsV2.slice(0,index))assert.equal(await this.status(prior),'verified');
    this.write(step,'intent',now);
  }
  async acknowledge(step:TechnicalE2eCombinedStepV2,now:number,evidenceHash:string){
    assert.equal(await this.status(step),'pending');this.write(step,'ack',now,evidenceHash);
  }
}
