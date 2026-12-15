import assert from 'node:assert/strict';
import {readFileSync,openSync,writeSync,fsyncSync,closeSync,mkdirSync,existsSync,readdirSync,lstatSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../../lib/cloud-worker-contract.js';
import {releaseHash,type ReleaseCompletion,type ReleaseJournal,type ReleasePhase,type CfnReleasePhase} from '../../lib/adaptive-release-transaction.js';

const twelveDigitToken=/<TWELVE_DIGITS:([A-J]{12})>/g,alphabet='ABCDEFGHIJ';
const sensitiveEvidenceKeys=new Set(['Location','Credentials','AccessKeyId','SecretAccessKey','SessionToken']);
function encodeTwelveDigits(value:string){return [...value].map(x=>alphabet[Number(x)]).join('');}
function decodeTwelveDigits(value:string){return [...value].map(x=>String(alphabet.indexOf(x))).join('');}

/** Account IDs and unrelated twelve-digit string fragments need distinct
 * representations. Lambda revision UUIDs can legally end in twelve decimal
 * digits; treating that suffix as an account ID destroys the readback hash. */
export function redactAdaptiveReleaseEvidence(value:unknown,account:string):unknown {
  assert.match(account,/^\d{12}$/);
  return JSON.parse(JSON.stringify(value,(key,current)=>{
    if(sensitiveEvidenceKeys.has(key))return undefined;
    if(typeof current==='number'&&Number.isInteger(current)&&/^\d{12}$/.test(String(current)))
      throw Error('twelve-digit numeric evidence requires an explicit typed codec');
    if(typeof current!=='string')return current;
    assert(!current.includes('<ACCOUNT_ID>')&&!current.includes('<TWELVE_DIGITS:'),'reserved evidence marker in source value');
    const encodeFragments=(text:string)=>text.replace(/\b\d{12}\b/g,digits=>`<TWELVE_DIGITS:${encodeTwelveDigits(digits)}>`);
    // Revision IDs are opaque identifiers, even in the one-in-a-trillion case
    // where their decimal UUID suffix happens to equal this AWS account ID.
    if(/^revisionid$/i.test(key))return encodeFragments(current);
    return encodeFragments(current.replaceAll(account,'<ACCOUNT_ID>'));
  }));
}
export function restoreAdaptiveReleaseEvidence(value:unknown,account:string):unknown {
  assert.match(account,/^\d{12}$/);
  return JSON.parse(JSON.stringify(value,(_key,current)=>typeof current==='string'?
    current.replace(twelveDigitToken,(_all,encoded)=>decodeTwelveDigits(encoded)).replaceAll('<ACCOUNT_ID>',account):current));
}

/** Account-free metadata journal. No directory removal, rewriting, mutable
 * "latest" receipt or automatic repair of a truncated entry. Incomplete local
 * files fail closed; inspecting AWS does not authorize a second mutation. */
export class AdaptiveReleaseFileJournal implements ReleaseJournal {
  private readonly directory: string;
  constructor(directory: string) { this.directory=resolve(directory); mkdirSync(this.directory,{recursive:true}); }
  private file(key: string) {
    assert.match(key,/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/); assert(key.length<=180);
    return join(this.directory,key.replace('/','--')+'.json');
  }
  get(key: string) {
    const file=this.file(key); if(!existsSync(file))return undefined;
    const raw=readFileSync(file,'utf8'); assert(raw.length<=65536,'journal entry oversized');
    const value=JSON.parse(raw); assert.equal(JSON.stringify(value)+'\n',raw,'noncanonical or truncated journal'); return value;
  }
  putExclusive(key: string,value: unknown) {
    const raw=JSON.stringify(value)+'\n'; assert(raw.length<=65536);
    assert(!/\b[0-9]{12}\b|arn:aws:|AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}/.test(raw),'journal must not contain account/credential identifiers');
    const fd=openSync(this.file(key),'wx',0o600);
    try {writeSync(fd,raw);fsyncSync(fd);} finally {closeSync(fd);}
  }
}

/** Content-addressed, append-only evidence for the concrete CFN transport.
 * Transport redacts before calling this sink; this independent guard rejects
 * leaked account IDs, credentials or presigned download links. Identical reads
 * reuse identical bytes, never overwrite a previous "latest" observation. */
export class AdaptiveReleaseEvidenceJournal {
  private readonly directory:string;
  constructor(directory:string){this.directory=resolve(directory);mkdirSync(this.directory,{recursive:true});}
  save(label:string,value:unknown){
    assert.match(label,/^[a-z][a-z0-9-]{0,119}$/);
    const raw=JSON.stringify(value)+'\n';assert(Buffer.byteLength(raw)<=4_000_000);
    assert(!/\b\d{12}\b|(?:AKIA|ASIA)[A-Z0-9]{16}|X-Amz-(?:Signature|Credential|Security-Token)|"(?:SecretAccessKey|SessionToken|AccessKeyId)"/i.test(raw),
      'release evidence must be redacted');
    const digest=contentHash(Buffer.from(raw)),file=join(this.directory,label+'-'+digest.slice(7)+'.json');
    if(existsSync(file)){assert.equal(readFileSync(file,'utf8'),raw,'corrupt content-addressed evidence');return digest;}
    const fd=openSync(file,'wx',0o600);try{writeSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}return digest;
  }
  /** Recover the exact predecessor readback which produced a durable completion
   * receipt. This is deliberately a bounded local lookup, not a reconstruction
   * from an already-mutated CloudFormation stack. Evidence is account-redacted
   * at rest and rebound only after both receipt hashes have been checked. */
  loadPhaseReadback(phase:CfnReleasePhase,completion:ReleaseCompletion,account:string){
    assert.match(account,/^\d{12}$/);assert.match(completion.qualifiedReadbackHash,/^sha256:[a-f0-9]{64}$/);
    assert.match(completion.retainedResourceReadbackHash,/^sha256:[a-f0-9]{64}$/);
    const prefix=phase+'-readback-',files=readdirSync(this.directory).filter(name=>name.startsWith(prefix)&&name.endsWith('.json'));
    assert(files.length<=1000,'release evidence file bound exceeded');const matches:any[]=[];
    for(const name of files){const file=join(this.directory,name),info=lstatSync(file);assert(info.isFile()&&!info.isSymbolicLink(),'linked release evidence refused');
      assert(info.size<=4_000_000,'release evidence oversized');const raw=readFileSync(file,'utf8');
      assert.equal(JSON.stringify(JSON.parse(raw))+'\n',raw,'noncanonical or truncated release evidence');
      const redacted=JSON.parse(raw),readback=redacted?.readback;if(!readback?.qualified||!readback?.retained)continue;
      const rebound:any=restoreAdaptiveReleaseEvidence(readback,account);
      if(releaseHash(rebound.qualified)===completion.qualifiedReadbackHash&&releaseHash(rebound.retained)===completion.retainedResourceReadbackHash)matches.push(rebound);
    }
    assert(matches.length,'durable predecessor readback evidence not found');
    for(const value of matches.slice(1))assert.deepEqual(value,matches[0],'ambiguous predecessor readback evidence');
    return structuredClone(matches[0]);
  }
  /** Append a new content-addressed recovery observation only after a caller
   * has independently reconstructed the exact live readback. The immutable
   * completion remains authoritative; neither hash can be migrated or
   * normalized to make a candidate fit. */
  appendRecoveredPhaseReadback(phase:ReleasePhase,completion:ReleaseCompletion,readback:{qualified:unknown;retained:unknown},account:string){
    assert(readback?.qualified&&readback?.retained,'complete recovery readback required');
    assert.equal(releaseHash(readback.qualified),completion.qualifiedReadbackHash,'recovered qualified readback hash mismatch');
    assert.equal(releaseHash(readback.retained),completion.retainedResourceReadbackHash,'recovered retained readback hash mismatch');
    const digest=this.save(`${phase}-readback-recovery`,redactAdaptiveReleaseEvidence({schemaVersion:'14B.adaptive-release-readback-recovery.1',readback},account));
    const recovered=this.loadPhaseReadback(phase,completion,account);assert.deepEqual(recovered,readback);
    return {digest,readback:structuredClone(recovered)};
  }
}
