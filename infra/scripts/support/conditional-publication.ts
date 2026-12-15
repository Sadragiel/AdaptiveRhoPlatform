import assert from 'node:assert/strict';
export function conditionalPutArguments(i:{bucket:string;key:string;sha256:string;kind:'zip'|'setting'},account:string,file:string){
 assert(/^\d{12}$/.test(account));assert(/^sha256:[a-f0-9]{64}$/.test(i.sha256));
 return ['s3api','put-object','--bucket',i.bucket,'--key',i.key,'--body',file,'--if-none-match','*','--expected-bucket-owner',account,
  '--content-type',i.kind==='zip'?'application/zip':'application/json','--checksum-sha256',Buffer.from(i.sha256.slice(7),'hex').toString('base64')];
}
/** One bounded transport retry only AFTER a successful, exact-prefix S3 read
 * observed absence. Conditional PUT remains mandatory even after that read;
 * a concurrent/late accepted write must never create a second object version. */
export function inspectReconciledPublicationRetry(intent:any,reconciliation:any,failure:any,now:number){
 assert.equal(failure.operation,'s3:PutObject');assert.equal(failure.error,'socket hang up');assert.equal(failure.writeGate,true);
 assert.deepEqual(reconciliation.intent,intent);assert.equal(reconciliation.readOnly,true);assert.equal(reconciliation.currentObjectPresent,false);
 assert.equal(reconciliation.response.Prefix,intent.key);assert.equal(reconciliation.response.IsTruncated,false);
 assert.equal(reconciliation.response.KeyCount,0);assert.equal(reconciliation.response.Contents?.length??0,0);
 const at=Date.parse(reconciliation.at),started=Date.parse(intent.at);assert(Number.isFinite(at)&&Number.isFinite(started)&&at>started&&at<=now&&now-at<=900000);
 return{conditionalCreateStillRequired:true,maximumTransportRetries:1,overwriteAuthorized:false};
}
