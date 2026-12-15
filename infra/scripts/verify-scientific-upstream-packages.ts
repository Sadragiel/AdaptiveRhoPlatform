/** Offline package smoke. Only malformed requests are invoked, deliberately
 * rejected BEFORE any SDK client/registry call. This is not a live Lambda test. */
import assert from 'node:assert/strict';import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';import {resolve,relative,join} from 'node:path';
import {createRequire} from 'node:module';import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';import {upstreamFixture} from '../test/fixtures/scientific-upstream.js';
import {scientificUpstreamKinds} from '../lib/scientific-upstream-registry-v2.js';
const root=resolve(__dirname,'../..'),art=join(root,'artifacts/step14b'),args=process.argv.slice(2),require=createRequire(__filename),results:any[]=[];
assert.equal(args.length,3);const prior={profile:process.env.SCIENTIFIC_UPSTREAM_PROFILE,hash:process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH};
async function main(){try{
 for(const [index,kind]of scientificUpstreamKinds.entries()){
  const directory=resolve(art,args[index]);assert(relative(art,directory).startsWith('upstream-'+kind+'-package-'));assert(!relative(art,directory).includes('..'));
  const manifest=JSON.parse(readFileSync(join(directory,'manifest.json'),'utf8'));assert.equal(manifest.schema,'14B.scientific-upstream-package.1');assert.equal(manifest.kind,kind);
  assert.equal(manifest.uploaded,false);assert.equal(manifest.repeatedBuildsMatch,true);assert.equal(manifest.builds.length,2);
  for(const receipt of manifest.builds){const zip=resolve(directory,receipt.zip);assert(!relative(directory,zip).startsWith('..'));
   const bytes=readFileSync(zip);assert.equal(bytes.length,receipt.bytes);assert.equal(contentHash(bytes),'sha256:'+receipt.sha256);
   assert.equal(contentHash(readFileSync(join(directory,receipt.zip.split('/')[0],'index.js'))),'sha256:'+receipt.bundleSha256);}
  const fixture=upstreamFixture(kind);process.env.SCIENTIFIC_UPSTREAM_PROFILE=fixture.profileRaw;process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH=fixture.profileHash;
  const mod=require(join(directory,'build-1/index.js'));assert.equal(typeof mod.handler,'function');
  await assert.rejects(mod.handler({},fixture.context),/scientific upstream binding unconfirmed/);
  results.push({kind,directory:relative(root,directory).replaceAll('\\','/'),manifestHash:contentHash(readFileSync(join(directory,'manifest.json'))),sha256:'sha256:'+manifest.builds[0].sha256,
   bytes:manifest.builds[0].bytes,key:manifest.key,doubleBuildVerified:true,bundleLoaded:true,invalidInputRejectedBeforeSdk:true,
   validRuntimeIoTested:false,published:false});
 }
}finally{if(prior.profile===undefined)delete process.env.SCIENTIFIC_UPSTREAM_PROFILE;else process.env.SCIENTIFIC_UPSTREAM_PROFILE=prior.profile;
 if(prior.hash===undefined)delete process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH;else process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH=prior.hash;}
 const directory=join(art,'upstream-package-verification-'+randomUUID());mkdirSync(directory);
 const evidence={schemaVersion:'14B.scientific-upstream-package-verification.1',at:new Date().toISOString(),status:'PASS_LOCAL_PACKAGE_LOAD_AND_REJECTION',results,awsCalls:0,launchAuthorized:false};
 writeFileSync(join(directory,'verification.json'),JSON.stringify(evidence,null,2),{flag:'wx'});console.log(JSON.stringify({directory,...evidence}));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
