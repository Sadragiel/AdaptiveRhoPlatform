/** Offline size estimate for plain DocumentClient items emitted by this project.
 * AWS: CapacityUnitCalculations.html. Strings/names use UTF-8; nested maps/lists
 * add 3 bytes plus 1 per element. Numbers conservatively reserve 32 bytes rather
 * than claiming exact variable-length encoding. Storage's base 100 bytes and
 * optional feature/index overhead are NOT request-capacity bytes.
 * Unknown document types fail, never stringify them into an invented estimate. */
export function scientificDynamoItemBytesUpperV2(item:unknown):number {
 const active=new Set<object>();
 function map(value:unknown):value is Record<string,unknown>{
  return value!==null&&typeof value==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
 }
 function size(value:unknown,depth:number):number {
  if(depth>32)throw Error('DynamoDB size depth exceeds supported bound');
  if(typeof value==='string')return Buffer.byteLength(value,'utf8');
  if(typeof value==='number'){
   if(!Number.isFinite(value))throw Error('nonfinite DynamoDB number');
   return 32;
  }
  if(value===null||typeof value==='boolean')return 1;
  if(value instanceof Uint8Array)return value.byteLength;
  if(!Array.isArray(value)&&!map(value))throw Error('unsupported DynamoDB document type');
  if(active.has(value))throw Error('cyclic DynamoDB document');
  active.add(value);
  let bytes=3;
  if(Array.isArray(value)){
   for(let i=0;i<value.length;i++){
    if(!Object.hasOwn(value,i))throw Error('sparse DynamoDB list');
    bytes+=1+size(value[i],depth+1);
   }
  } else for(const [name,entry]of Object.entries(value))bytes+=Buffer.byteLength(name)+1+size(entry,depth+1);
  active.delete(value);
  if(!Number.isSafeInteger(bytes))throw Error('DynamoDB size overflow');
  return bytes;
 }
 if(!map(item))throw Error('DynamoDB item must be a plain map');
 // The top-level item is not a nested Map attribute and has no per-field +1.
 active.add(item);let bytes=0;
 for(const [name,value]of Object.entries(item))bytes+=Buffer.byteLength(name)+size(value,1);
 if(!Number.isSafeInteger(bytes))throw Error('DynamoDB size overflow');
 return bytes;
}
