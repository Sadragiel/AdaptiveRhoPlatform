/** Prepare a validator scope-overlay build context for the resolved pilot.
 * Local-only and restart-safe; no AWS calls. */
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';

assert.equal(process.argv.length,2);
const root=resolve(__dirname,'../..'),resolved=join(root,'artifacts/pre-pilot/20260918-pilot-resolved-v2');
const scope=readFileSync(join(resolved,'validator-scope.json')),resolution=JSON.parse(readFileSync(join(resolved,'resolution.json'),'utf8'));
const scopeHash=contentHash(scope);assert.equal(scopeHash,resolution.validatorScopeHash);
const baseDigest='sha256:d63b2f95abdc5813d04fe23b8d85829374b7dc86fa2d31c4bc48036bbc980f56';
const id=contentHash(Buffer.concat([scope,Buffer.from(baseDigest)])).slice(7,39),name=`adaptive-upstream-validator-${id}`,dir=join(root,'artifacts/step14b',name);
const manifest={schemaVersion:'14B.adaptive-upstream-validator-package.1',campaign:resolution.campaign,
 configurationHash:'sha256:446a50c49a1d1f01f0ca0f1e7fb6b94cfffbaf127ea90e667fd88ffdbee24185',scopeHash,baseDigest,
 localTag:`adaptive-rho-validator:pilot-${id}`,imageTag:`step14b-pilot-validator-${id}`,resolution:'artifacts/pre-pilot/20260918-pilot-resolved-v2/resolution.json',
 awsCalls:0,published:false,deployable:false,launchAuthorized:false};
const files:Record<string,Buffer>={
 'package/validator-scope.json':scope,
 'package/Dockerfile':Buffer.from(`FROM adaptive-rho-validator:adaptive-upstream-base@${baseDigest}\nCOPY validator-scope.json /app/validator-scope.json\n`),
 'manifest.json':Buffer.from(JSON.stringify(manifest,null,2))
};
for(const path of [dir,join(dir,'package')])if(!existsSync(path))mkdirSync(path,{recursive:true});
for(const[name,bytes]of Object.entries(files)){const path=join(dir,name);if(existsSync(path))assert.equal(contentHash(readFileSync(path)),contentHash(bytes),`${name} drift`);else writeFileSync(path,bytes,{flag:'wx'});}
console.log(JSON.stringify({status:'PASS',name,directory:dir,...manifest}));
