/** Local cached-base scope overlay and isolated parser smoke. No AWS APIs. */
import assert from 'node:assert/strict';import {readFileSync,writeFileSync,existsSync} from 'node:fs';import {resolve,join} from 'node:path';import {execFileSync} from 'node:child_process';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {assertImageRuntimeConfigEquivalent} from '../lib/image-config-equivalence.js';
const root=resolve(__dirname,'../..'),args=process.argv.slice(2),verifyOnly=args[1]==='--verify-only';assert.equal(args.length,verifyOnly?2:1);assert(/^adaptive-upstream-validator-[a-f0-9]{32}$/.test(args[0]));
const dir=join(root,'artifacts/step14b',args[0]),m=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8')),
 run=(a:string[],timeout=60000)=>execFileSync('docker',a,{encoding:'utf8',timeout,maxBuffer:4e6,windowsHide:true}),save=(p:string,v:unknown)=>writeFileSync(join(dir,p),JSON.stringify(v,null,2),{flag:'wx'});
assert.equal(m.schemaVersion,'14B.adaptive-upstream-validator-package.1');assert.equal(m.published,false);
assert.equal(existsSync(join(dir,'build-intent.json')),verifyOnly,'inspect prior attempt; resume with --verify-only, never rebuild blindly');
assert.equal(contentHash(readFileSync(join(dir,'package/validator-scope.json'))),m.scopeHash);
assert.equal(readFileSync(join(dir,'package/Dockerfile'),'utf8'),`FROM adaptive-rho-validator:adaptive-upstream-base@${m.baseDigest}\nCOPY validator-scope.json /app/validator-scope.json\n`);
const before=JSON.parse(run(['image','inspect',m.baseDigest]))[0];assert.equal(before.Id,m.baseDigest);assert.equal(before.Os,'linux');assert.equal(before.Architecture,'amd64');assert.equal(before.Config.User,'65532:65532');
if(!verifyOnly){save('build-intent.json',{at:new Date().toISOString(),localTag:m.localTag,baseDigest:m.baseDigest,scopeHash:m.scopeHash,awsCalls:0});
 run(['tag',m.baseDigest,'adaptive-rho-validator:adaptive-upstream-base']);
 run(['buildx','build','--load','--pull=false','--network=none','--platform','linux/amd64','--provenance=false','--sbom=false','--metadata-file',join(dir,'build-metadata.json'),'-t',m.localTag,join(dir,'package')]);}
const metadata=JSON.parse(readFileSync(join(dir,'build-metadata.json'),'utf8')),digest=metadata['containerimage.digest'],after=JSON.parse(run(['image','inspect',m.localTag]))[0];
assert(/^sha256:[a-f0-9]{64}$/.test(digest));assert.equal(after.Id,digest);assert.equal(after.Os,'linux');assert.equal(after.Architecture,'amd64');const configReview=assertImageRuntimeConfigEquivalent(before.Config,after.Config);
assert.deepEqual(after.RootFS.Layers.slice(0,-1),before.RootFS.Layers);assert.equal(after.RootFS.Layers.length,before.RootFS.Layers.length+1);
const name='adaptive-validator-check-'+args[0].split('-').at(-1),python=[
 'import hashlib,json,sys',
 'from pathlib import Path',
 'from adaptive_rho.scientific_validator_scope_config_v2 import load_scope_bytes',
 'raw=Path("/app/validator-scope.json").read_bytes()',
 'scope=load_scope_bytes(raw,sys.argv[1])',
 'h="sha256:"+hashlib.sha256(b"".join((Path("/app/python/adaptive_rho/neural")/n).read_bytes() for n in ["scorer.py","train.py"])).hexdigest()',
 'assert scope.source_hash==h',
 'assert scope.campaign==sys.argv[2] and scope.cloud_execution',
 'import adaptive_rho.scientific_validator_lambda_v2',
 'print(json.dumps({"scopeHash":sys.argv[1],"campaign":scope.campaign,"sourceHash":h,"imports":"PASS"}))'
].join('\n');let smoke:any;
try{smoke=JSON.parse(run(['run','--rm','--name',name,'--pull','never','--network','none','--read-only','--cpus','1','--memory','1g','--cap-drop','ALL','--security-opt','no-new-privileges',
 '--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--entrypoint','/usr/local/bin/python3.12',m.localTag,'-c',python,m.scopeHash,m.campaign]));}
catch(error){try{run(['stop','--time','5',name],10000);}catch{/* auto-removed or already absent */}throw error;}
assert.equal(smoke.scopeHash,m.scopeHash);assert.equal(smoke.campaign,m.campaign);assert.equal(smoke.imports,'PASS');
const result={at:new Date().toISOString(),campaign:m.campaign,manifestDigest:digest,configDigest:metadata['containerimage.config.digest'],scopeHash:m.scopeHash,baseDigest:m.baseDigest,
 runtimeConfigEquivalent:true,configReview,baseLayersPreserved:true,newLayers:1,localSmoke:smoke,awsCalls:0,published:false,launchAuthorized:false};
save('image-local-verified.json',result);console.log(JSON.stringify({directory:dir,...result}));
