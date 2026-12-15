import {GetCommand,TransactWriteCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {contentHash} from './cloud-worker-contract.js';
import type {AdaptiveControllerScope} from './adaptive-controller-scope.js';

export interface AdaptiveTickKey {scopeHash:string;executionArn:string;sequence:number;owner:string}
export interface AdaptiveTickJournal {
 begin(key:AdaptiveTickKey,signal:AbortSignal):Promise<{status:'claimed'}|{status:'replayed';canonical:string}>;
 complete(key:AdaptiveTickKey,canonical:string,signal:AbortSignal):Promise<void>;
}
/** Controller-only sequential journal. No lease takeover, retry of a claimed
 * tick, grant writer or monthly debit. An uncertain in-flight tick requires
 * diagnosis; independent watchdog still enforces task/campaign deadlines. */
export class DynamoAdaptiveTickJournal implements AdaptiveTickJournal {
 private readonly scope:AdaptiveControllerScope;
 constructor(private readonly db:DynamoDBDocumentClient,private readonly table:string,scope:AdaptiveControllerScope,private readonly scopeHash:string,
  private readonly clock=()=>Math.floor(Date.now()/1000)){
  this.scope=structuredClone(scope);if(!table||scopeHash.length!==71||!/^sha256:[a-f0-9]{64}$/.test(scopeHash))throw Error('invalid controller journal');
 }
 private key(sk:string){return {pk:`ADAPTIVE_CAMPAIGN#${this.scope.campaign}`,sk};}
 private validate(k:AdaptiveTickKey){
  if(k.scopeHash!==this.scopeHash||k.executionArn!==this.scope.executionArn||!Number.isSafeInteger(k.sequence)||k.sequence<0||k.sequence>=this.scope.maximumTicks||
   typeof k.owner!=='string'||k.owner.length!==36||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(k.owner))throw Error('unbound controller tick');
 }
 private async get(sk:string,signal:AbortSignal){return (await this.db.send(new GetCommand({TableName:this.table,Key:this.key(sk),ConsistentRead:true}),{abortSignal:signal})).Item;}
 private prior(row:any,k:AdaptiveTickKey):{status:'replayed';canonical:string}|null{
  if(!row)return null;
  if(row.version!=='14B.adaptive-tick.1'||row.scope_hash!==this.scopeHash||row.execution_arn!==k.executionArn||row.sequence!==k.sequence||
   row.status!=='DONE'||typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>65536||contentHash(Buffer.from(row.canonical))!==row.digest)
   throw Error('controller tick unresolved or corrupt; do not retry');
  return {status:'replayed',canonical:row.canonical};
 }
 async begin(k:AdaptiveTickKey,signal:AbortSignal){
  this.validate(k);signal.throwIfAborted();if(await this.db.config.region()!=='us-east-1'||await this.db.config.maxAttempts()!==1)throw Error('controller journal client unbounded');
  const sk=`TICK#${String(k.sequence).padStart(3,'0')}`,prior=this.prior(await this.get(sk,signal),k);if(prior)return prior;
  const now=this.clock(),s=this.scope;if(!Number.isSafeInteger(now)||now<0||now>=s.deadline)throw Error('controller deadline expired');
  await this.db.send(new TransactWriteCommand({TransactItems:[
   {ConditionCheck:{TableName:this.table,Key:this.key('GRANT'),
    ConditionExpression:'grant_hash = :grant AND initial_session_hash = :initial AND funded = :yes AND cancelled = :no AND adaptive_launch_enabled = :yes AND deadline = :deadline AND deadline > :now AND controller_scope_hash = :scope AND controller_execution_arn = :execution',
    ExpressionAttributeValues:{':grant':s.grantHash,':initial':s.initialSessionHash,':yes':true,':no':false,':deadline':s.deadline,':now':now,':scope':this.scopeHash,':execution':s.executionArn}}},
   {Put:{TableName:this.table,Item:{...this.key('TICK_CURSOR'),version:'14B.adaptive-tick-cursor.1',scope_hash:this.scopeHash,execution_arn:k.executionArn,sequence:k.sequence,owner:k.owner,status:'RUNNING'},
    ConditionExpression:k.sequence===0?'attribute_not_exists(pk)':'scope_hash = :scope AND execution_arn = :execution AND #seq = :previous AND #status = :done',
    ...(k.sequence===0?{}:{ExpressionAttributeNames:{'#seq':'sequence','#status':'status'},ExpressionAttributeValues:{':scope':this.scopeHash,':execution':k.executionArn,':previous':k.sequence-1,':done':'DONE'}})}},
   {Put:{TableName:this.table,Item:{...this.key(sk),version:'14B.adaptive-tick.1',scope_hash:this.scopeHash,execution_arn:k.executionArn,sequence:k.sequence,owner:k.owner,status:'RUNNING',started_at:now},ConditionExpression:'attribute_not_exists(pk)'}}
  ]}),{abortSignal:signal});
  // Lost write ACK cannot grant execution. A later duplicate sees RUNNING and
  // stops; no blind transaction retry or ambiguous takeover.
  return {status:'claimed' as const};
 }
 async complete(k:AdaptiveTickKey,canonical:string,signal:AbortSignal){
  this.validate(k);if(typeof canonical!=='string'||Buffer.byteLength(canonical)>65536||JSON.stringify(JSON.parse(canonical))!==canonical)throw Error('invalid controller tick result');
  if(await this.db.config.maxAttempts()!==1)throw Error('controller completion retries forbidden');
  const sk=`TICK#${String(k.sequence).padStart(3,'0')}`,condition='scope_hash = :scope AND execution_arn = :execution AND #seq = :seq AND #owner = :owner AND #status = :running',
   values={':scope':this.scopeHash,':execution':k.executionArn,':seq':k.sequence,':owner':k.owner,':running':'RUNNING',':done':'DONE'},names={'#seq':'sequence','#owner':'owner','#status':'status'};
  try{await this.db.send(new TransactWriteCommand({TransactItems:[
   {Update:{TableName:this.table,Key:this.key(sk),UpdateExpression:'SET #status = :done, canonical = :canonical, digest = :digest',ConditionExpression:condition,
    ExpressionAttributeNames:names,ExpressionAttributeValues:{...values,':canonical':canonical,':digest':contentHash(Buffer.from(canonical))}}},
   {Update:{TableName:this.table,Key:this.key('TICK_CURSOR'),UpdateExpression:'SET #status = :done',ConditionExpression:condition,ExpressionAttributeNames:names,ExpressionAttributeValues:values}}
  ]}),{abortSignal:signal});}
  catch(e){
   if(/AccessDenied|Unauthorized/.test((e as Error).name)||signal.aborted)throw e;
   const prior=this.prior(await this.get(sk,signal),k);if(!prior||prior.canonical!==canonical)throw e; // One read-only reconciliation, never a second write.
  }
 }
}
