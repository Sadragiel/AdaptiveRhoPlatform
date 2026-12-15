import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const source=readFileSync(resolve(__dirname,'../scripts/inspect-adaptive-host-dependencies.ts'),'utf8');
test('dependency inspector permits only read operations and the existing CDK read session',()=>{
 const allowed=source.match(/const allowed=new Set\(\[([\s\S]*?)\]\);/)![1].match(/'[^']+'/g)!.map(s=>s.slice(1,-1));
 assert.equal(allowed.length,16);
 for(const op of allowed)assert(/^(sts:(get-caller-identity|assume-role)|[a-z]+:(get-|describe-|list-))/.test(op),op);
 assert(source.includes('cdk-hnb659fds-deploy-role-'));
 assert(!source.includes('file-publishing-role'));
 assert(source.includes("AWS_MAX_ATTEMPTS:'1'"));
});
test('dependency review reads full properties and full template without weakening original scope',()=>{
 for(const marker of ["'--include-property-values'",'hash(proposed),scope.templateHash','hash(t),scope.baselineHash',
  'reviewAdaptiveHostReleaseChangeSet(changeSet,proposed)','assert(strictRejected',
  "assert.equal(profile.runtime.taskDefinition,readback.taskDefinition)",'executeAuthorized:false','launchAuthorized:false'])assert(source.includes(marker),marker);
 assert(source.includes('step14b-adaptive-host-67671e27985f42089547108b960974f9'));
 assert(!source.includes('PutObjectCommand'));
});
