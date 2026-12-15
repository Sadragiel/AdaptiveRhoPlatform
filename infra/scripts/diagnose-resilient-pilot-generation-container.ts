/** Network-disabled reproduction of the exact immutable generation capsule.
 * It performs no AWS calls and writes only inside an ephemeral container. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const root=resolve(__dirname,'../..');
const rows=JSON.parse(readFileSync(resolve(root,
  'artifacts/research-fast-path/20261009-simplified-path/step5-resilient-pilot-recovery-20261103/settings-publications.redacted.json'),'utf8'));
const generation=rows.find((row:any)=>row.stage==='generation');
assert(generation?.target?.bodyBase64);
const inside=String.raw`
const fs=require('node:fs'),cp=require('node:child_process'),crypto=require('node:crypto');
const capsule=JSON.parse(Buffer.from(process.env.CAPSULE_B64,'base64').toString('utf8'));
fs.mkdirSync('/tmp/work/artifacts/pilot',{recursive:true});
const canonical=x=>JSON.stringify(x);
fs.writeFileSync('/tmp/work/artifacts/pilot/profile.json',canonical(capsule.profile));
fs.writeFileSync('/tmp/work/artifacts/pilot/generation-settings.json',canonical(capsule.compiled_settings.generation));
const hash='sha256:'+crypto.createHash('sha256').update(fs.readFileSync('/tmp/work/artifacts/pilot/generation-settings.json')).digest('hex');
const run=(file,args)=>{const r=cp.spawnSync(file,args,{encoding:'utf8',stdio:['ignore','pipe','pipe']});
 process.stdout.write(r.stdout||'');process.stderr.write(r.stderr||'');if(r.status!==0)process.exit(r.status??1);};
const preflight="import sys,json;sys.path.insert(0,'/app/python');from pathlib import Path;from adaptive_rho.pilot.settings import compile_settings;p=json.loads(Path('/tmp/work/artifacts/pilot/profile.json').read_text());x=compile_settings(p,'artifacts/pilot',capsule_id);assert json.loads(Path('/tmp/work/artifacts/pilot/generation-settings.json').read_text())==x['generation'];print('python-preflight-pass')".replace('capsule_id',JSON.stringify(capsule.experiment_id));
run('/usr/local/bin/python',['-I','-c',preflight]);
run('/usr/share/dotnet/dotnet',['/app/generator/AdaptiveRho.Cli.dll','generate-pilot-worker','/tmp/work/artifacts/pilot/generation-settings.json','--workspace','/tmp/work','--settings-sha256',hash]);
console.log('dotnet-generation-pass');
const execute="import sys,json;sys.path.insert(0,'/app/python');from pathlib import Path;from adaptive_rho.pilot.stages import run;from adaptive_rho.pilot.settings import compile_settings;root=Path('/tmp/work');p=json.loads((root/'artifacts/pilot/profile.json').read_text());x=compile_settings(p,'artifacts/pilot',capsule_id);run(root,p,x['profile_hash'],capsule_id,'generation');print('python-execute-pass')".replaceAll('capsule_id',JSON.stringify(capsule.experiment_id));
run('/usr/local/bin/python',['-I','-c',execute]);
`;
const out=execFileSync('docker',['run','--rm','--network','none','--entrypoint','node','-e','CAPSULE_B64='+generation.target.bodyBase64,
  'adaptive-rho-pilot-python:pilot-release-384c31c5e2de4477b2e174478a229116','-e',inside],
 {encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:16e6,stdio:['ignore','pipe','pipe']});
console.log(out);
