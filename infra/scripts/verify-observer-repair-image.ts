/** Local no-network scope-overlay validation; no AWS clients or credentials. */
import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {readFileSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {contentHash} from '../lib/cloud-worker-contract.js';
assert.equal(process.argv.length,2);const dir=resolve(__dirname,'../../artifacts/step14b/observer-repair-74484543a86f468d9a9264ac4884a266');const m=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
const digest='sha256:e5ad6b79d49fdd18a3a8048dbfb505d3ccc764b39c2dcbdb201c7410f73c4844',config='sha256:c84ec7dfa98913d7c5dda2fc91c62d03c1d4a1185d62b92e12c064b98de4baec';
function docker(a:string[]){return execFileSync('docker',a,{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:8e6,stdio:['ignore','pipe','pipe']});}
assert.equal(contentHash(readFileSync(join(dir,'validator-package/validator-scope.json'))),m.scopeHash);
const image=JSON.parse(docker(['image','inspect',digest]))[0],old=JSON.parse(docker(['image','inspect',m.oldValidatorDigest]))[0];
assert.equal(image.Id,digest);assert.equal(image.Os,'linux');assert.equal(image.Architecture,'amd64');assert.equal(image.Config.User,'65532:65532');assert.deepEqual(image.Config,old.Config);assert.deepEqual(image.RootFS.Layers.slice(0,-1),old.RootFS.Layers);assert.equal(image.RootFS.Layers.length,old.RootFS.Layers.length+1);
const code=`from pathlib import Path
from hashlib import sha256
import json, boto3, awslambdaric
from adaptive_rho.scientific_validator_scope_config_v2 import load_scope_bytes
raw=Path('/app/validator-scope.json').read_bytes()
scope=load_scope_bytes(raw, '${m.scopeHash}')
item=json.loads(raw)
assert item['campaign']=='${m.campaign}'
paths=sorted([Path('/app/python/adaptive_rho/neural/scorer.py'),Path('/app/python/adaptive_rho/neural/train.py')])
assert 'sha256:'+sha256(b''.join(p.read_bytes() for p in paths)).hexdigest()==item['source_hash']
print('scope, unchanged source hash and imports PASS')`;
const output=docker(['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','512m','--cpus','1','--entrypoint','python',digest,'-c',code]);assert(output.includes('PASS'));
const result={at:new Date().toISOString(),campaign:m.campaign,manifestDigest:digest,configDigest:config,scopeHash:m.scopeHash,baseDigest:m.oldValidatorDigest,unchangedConfig:true,baseLayersPreserved:true,newLayers:1,localSmoke:output.trim(),awsCalls:0,published:false};
writeFileSync(join(dir,'image-local-verified.json'),JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify(result));
