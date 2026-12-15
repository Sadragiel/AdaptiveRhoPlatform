import assert from 'node:assert/strict';
/** Docker inspect can include empty legacy container fields on an older image
 * and omit them on a BuildKit overlay. Only these exact empty values are
 * normalized; every nonempty/unknown field and all runtime settings stay exact. */
export function assertImageRuntimeConfigEquivalent(before:Record<string,unknown>,after:Record<string,unknown>){
 const empty:Record<string,unknown>={AttachStderr:false,AttachStdin:false,AttachStdout:false,Domainname:'',Hostname:'',Image:'',Labels:null,OnBuild:null,OpenStdin:false,StdinOnce:false,Tty:false,Volumes:null};
 const normalize=(value:Record<string,unknown>)=>Object.fromEntries(Object.entries(value).filter(([k,v])=>!Object.hasOwn(empty,k)||v!==empty[k]));
 assert.deepEqual(normalize(after),normalize(before));
 return{runtimeEquivalent:true,ignoredEmptyLegacyFields:Object.keys(empty).filter(k=>Object.hasOwn(before,k)!==Object.hasOwn(after,k))};
}
