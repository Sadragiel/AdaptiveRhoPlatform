import assert from 'node:assert/strict';
export const pairedRuntimeInventory='adaptive-runtime-renewal-700baad6-d3a9-4e46-b76d-4cbfa7978fb9';
export const pairedRuntimeInventoryHash='sha256:e3b95a7c4774571cec9e28321e6c216ccf058f5b25341563b50d883347ed8f59';
/** No account/API dependence. An absent receipt never authorizes a repeat push. */
export function pairedImageDisposition(existing:{imageDigest:string;imageTag:string}[],tag:string,digest:string,intentExists:boolean,mode:'preflight'|'publish'|'verify'){
 assert(['preflight','publish','verify'].includes(mode));assert.match(tag,/^step14b-adaptive-policy-(host|worker)-[a-f0-9]{32}$/);assert(!/[\r\n]/.test(tag));
 assert.match(digest,/^sha256:[a-f0-9]{64}$/);assert.equal(digest.length,71);
 const found=existing.filter(x=>x.imageTag===tag);assert(found.length<=1,'ambiguous immutable tag');
 if(found.length){assert.equal(found[0].imageDigest,digest,'existing tag differs: never overwrite');return 'readback' as const;}
 assert(!intentExists,'uncertain publication: read-only reconciliation required, no repeated push');
 if(mode==='verify')throw Error('approved image not present; verify mode cannot publish');
 return mode==='publish'?'push-once' as const:'absent' as const;
}
export function assertImmutablePairRepository(repo:any,account:string){
 assert.match(account,/^[0-9]{12}$/);assert.equal(account.length,12);assert.equal(repo.registryId,account);
 assert.equal(repo.repositoryName,'adaptive-rho-dev-workers');assert.equal(repo.repositoryArn,`arn:aws:ecr:us-east-1:${account}:repository/adaptive-rho-dev-workers`);
 assert.equal(repo.repositoryUri,`${account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers`);
 assert.equal(repo.imageTagMutability,'IMMUTABLE');assert.equal(repo.imageTagMutabilityExclusionFilters?.length??0,0);
}
export function assertPairPolicySimulation(sim:any,actions:readonly string[]){
 assert(!sim.IsTruncated);assert(!sim.Marker);assert.equal(sim.EvaluationResults.length,actions.length);
 assert.deepEqual(sim.EvaluationResults.map((x:any)=>x.EvalActionName).sort(),[...actions].sort());
 for(const x of sim.EvaluationResults){assert.equal(x.EvalDecision,'allowed',x.EvalActionName+' not allowed');assert.equal(x.MissingContextValues?.length??0,0);}
}
