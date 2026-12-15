import {GetCommand,PutCommand,type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {contentHash} from './cloud-worker-contract.js';
import type {AdaptiveAcceptanceStore} from './adaptive-result-collector.js';

/** Separate partition-key namespace: NEVER grant worker writes to this store.
 * An inserted receipt alone cannot change admission, capacity, grant or outcome. */
export class DynamoAdaptiveAcceptanceStore implements AdaptiveAcceptanceStore {
  constructor(private readonly db:DynamoDBDocumentClient,private readonly table:string) {
    if(!table)throw Error('acceptance table required');
  }
  private key(campaign:string,token:string){
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(campaign)||/[\r\n]/.test(campaign)||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token)||token.length!==36)throw Error('invalid acceptance key');
    return {pk:`ADAPTIVE_ACCEPTANCE#${campaign}#${token}`,sk:'RECEIPT'};
  }
  async read(campaign:string,token:string,signal:AbortSignal){
    const row=(await this.db.send(new GetCommand({TableName:this.table,Key:this.key(campaign,token),ConsistentRead:true}),{abortSignal:signal})).Item;
    if(!row)return null;
    if(row.version!=='14B.adaptive-acceptance-store.1'||typeof row.canonical!=='string'||Buffer.byteLength(row.canonical)>16384||
      contentHash(Buffer.from(row.canonical))!==row.digest)throw Error('adaptive acceptance corrupt');
    return row.canonical as string;
  }
  async putOnce(campaign:string,token:string,canonical:string,signal:AbortSignal){
    if(await this.db.config.maxAttempts()!==1)throw Error('adaptive acceptance requires retries disabled');
    const key=this.key(campaign,token);
    if(typeof canonical!=='string'||Buffer.byteLength(canonical)>16384)throw Error('adaptive acceptance oversized');
    const r=JSON.parse(canonical);
    if(r.schemaVersion!=='14B.adaptive-acceptance.1'||r.campaign!==campaign||r.token!==token||JSON.stringify(r)!==canonical)
      throw Error('adaptive acceptance identity mismatch');
    await this.db.send(new PutCommand({TableName:this.table,Item:{...key,version:'14B.adaptive-acceptance-store.1',canonical,
      digest:contentHash(Buffer.from(canonical))},ConditionExpression:'attribute_not_exists(pk)'}),{abortSignal:signal});
  }
}
