/** Durable, account-redacted phase inputs. Read-only materialization can save
 * local evidence, but cannot publish or reconstruct a resume input from a stack
 * already modified by an earlier intent. No AWS client or default gates here. */
import assert from 'node:assert/strict';
import {mkdirSync, existsSync, readFileSync, openSync, writeSync, fsyncSync, closeSync, lstatSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {adaptiveReleasePhases, releaseHash, type ReleasePhase} from '../../lib/adaptive-release-transaction.js';
import {composeAdaptiveReleasePhase, type ReleasePhaseInput} from './adaptive-release-phase-factory.js';

const twelveDigitToken=/<TWELVE_DIGITS:([A-J]{12})>/g,alphabet='ABCDEFGHIJ';
const encodeTwelveDigits=(value:string)=>[...value].map(x=>alphabet[Number(x)]).join('');
const decodeTwelveDigits=(value:string)=>[...value].map(x=>String(alphabet.indexOf(x))).join('');
function redactInput(value:unknown,account:string){
  return JSON.parse(JSON.stringify(value,(key,current)=>{
    if(typeof current==='number'&&Number.isInteger(current)&&/^\d{12}$/.test(String(current)))
      throw Error('twelve-digit numeric input requires an explicit typed codec');
    if(typeof current!=='string')return current;
    assert(!current.includes('<ACCOUNT_ID>')&&!current.includes('<TWELVE_DIGITS:'),'reserved input marker in source value');
    const encode=(text:string)=>text.replace(/\b\d{12}\b/g,digits=>`<TWELVE_DIGITS:${encodeTwelveDigits(digits)}>`);
    // Revision IDs are opaque. Their decimal UUID suffix can coincide with the
    // AWS account ID and must still round-trip as revision evidence.
    if(/^revisionid$/i.test(key))return encode(current);
    return encode(current.replaceAll(account,'<ACCOUNT_ID>'));
  }));
}
function restoreInput(value:unknown,account:string){
  return JSON.parse(JSON.stringify(value,(_key,current)=>typeof current==='string'?
    current.replace(twelveDigitToken,(_all,encoded)=>decodeTwelveDigits(encoded)).replaceAll('<ACCOUNT_ID>',account):current));
}

const timingByteFields=['decision','prior','operating'] as const,maximumTimingByteLength=1_000_000;
function restoreCanonicalByteRecord(raw:unknown,field:string){
  assert(raw&&typeof raw==='object'&&!Array.isArray(raw),`${field} byte record must be an object`);
  const value=raw as Record<string,unknown>,keys=Object.keys(value);
  assert(keys.length>0&&keys.length<=maximumTimingByteLength,`${field} byte record size invalid`);
  assert.equal(keys.at(-1),String(keys.length-1),`${field} byte record is sparse or oversized`);
  const bytes=new Uint8Array(keys.length);
  for(let index=0;index<keys.length;index++){
    assert.equal(keys[index],String(index),`${field} byte record indices are not canonical`);
    const byte=value[keys[index]];assert(Number.isSafeInteger(byte)&&Number(byte)>=0&&Number(byte)<=255,`${field} byte record contains an invalid byte`);
    bytes[index]=Number(byte);
  }
  return bytes;
}
function restoreTypedInputBoundaries(raw:ReleasePhaseInput){
  const input=raw as ReleasePhaseInput&{timingDecision?:Record<string,unknown>};
  if(!Object.prototype.hasOwnProperty.call(input,'timingDecision'))return input;
  const timing=input.timingDecision;assert(timing&&typeof timing==='object'&&!Array.isArray(timing),'timingDecision must be an object');
  assert.deepEqual(Object.keys(timing).sort(),[...timingByteFields].sort(),'timingDecision byte field set changed');
  input.timingDecision=Object.fromEntries(timingByteFields.map(field=>[field,restoreCanonicalByteRecord(timing[field],`timingDecision.${field}`)]));
  return input;
}

export class AdaptiveReleaseInputStore {
  private readonly directory:string;
  constructor(directory:string) {
    this.directory=resolve(directory);mkdirSync(this.directory,{recursive:true});
    assert(!lstatSync(this.directory).isSymbolicLink(),'linked release input directory');
  }
  private file(phase:ReleasePhase,inputHash:string) {
    assert(adaptiveReleasePhases.includes(phase));assert.match(inputHash,/^sha256:[a-f0-9]{64}$/);
    return join(this.directory,phase+'-'+inputHash.slice(7)+'.json');
  }
  capture(phase:ReleasePhase,input:ReleasePhaseInput):string {
    assert.match(input.account,/^\d{12}$/);
    const composed=composeAdaptiveReleasePhase(phase,input),hash=composed.inputHash;
    // Persist the composer's canonical input, not mutable caller-owned objects.
    const text=JSON.stringify(composed.input);
    assert(!text.includes('<ACCOUNT_ID>'),'unresolved account binding');
    assert(!/"(?:SecretAccessKey|SessionToken|AccessKeyId|Credentials|Location)"|X-Amz-(?:Signature|Credential|Security-Token)/i.test(text),'sensitive input refused');
    const redactedInput=redactInput(composed.input,input.account),redacted=JSON.stringify(redactedInput);
    assert(!/\b\d{12}\b/.test(redacted),'unrecognized account-like identifier');
    const record={schemaVersion:'14B.release-input.1',phase,inputHash:hash,redactedInput};
    const raw=JSON.stringify(record)+'\n';assert(Buffer.byteLength(raw)<=4_000_000);
    const file=this.file(phase,hash);
    if(existsSync(file)){assert(!lstatSync(file).isSymbolicLink());assert.equal(readFileSync(file,'utf8'),raw,'frozen input changed');return hash;}
    const fd=openSync(file,'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
    return hash;
  }
  private restore(phase:ReleasePhase,inputHash:string,account:string):ReleasePhaseInput {
    assert.match(account,/^\d{12}$/);
    const file=this.file(phase,inputHash),info=lstatSync(file);
    assert(info.isFile()&&!info.isSymbolicLink()&&info.size<=4_000_000);
    const raw=readFileSync(file,'utf8'),record=JSON.parse(raw);
    assert.equal(JSON.stringify(record)+'\n',raw,'noncanonical/truncated input record');
    assert.deepEqual(Object.keys(record).sort(),['inputHash','phase','redactedInput','schemaVersion']);
    assert.equal(record.schemaVersion,'14B.release-input.1');assert.equal(record.phase,phase);assert.equal(record.inputHash,inputHash);
    assert(!/\b\d{12}\b/.test(raw),'unredacted stored input');
    const input=restoreTypedInputBoundaries(restoreInput(record.redactedInput,account) as ReleasePhaseInput);
    assert.equal(releaseHash(input),inputHash,'wrong account or corrupted frozen input');
    return input;
  }
  load(phase:ReleasePhase,inputHash:string,account:string):ReleasePhaseInput {
    const input=this.restore(phase,inputHash,account);
    assert.equal(composeAdaptiveReleasePhase(phase,input).inputHash,inputHash,'composer/source incompatibility');
    return input;
  }
  /** Recovery-only cold-resume path. It does not weaken ordinary load(): the
   * caller must bind both the immutable historical hash and the exact current
   * semantic normalization before any phase port is constructed. */
  loadExecutionCutoverCompletionRecovery(inputHash:string,account:string,expected:{historicalInputHash:string;normalizedInputHash:string}):ReleasePhaseInput {
    assert.equal(inputHash,expected.historicalInputHash,'historical execution-cutover input changed');
    const input=this.restore('execution-cutover',inputHash,account),normalized=composeAdaptiveReleasePhase('execution-cutover',input);
    assert.equal(normalized.inputHash,expected.normalizedInputHash,'historical execution-cutover normalization changed');
    assert.notEqual(normalized.inputHash,inputHash,'recovery compatibility is not required');
    return input;
  }
}
