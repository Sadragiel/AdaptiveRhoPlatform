[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
$bases=@(
 @{kind='python';digest='sha256:bdfd35eb21664947cc0023968f45741b2df494b9facc283c26ec70fae0595b97'},
 @{kind='execution';digest='sha256:e3a6a0a0867ecf0b79cf7d08843f4528f46cf6ad3c31b8126d537e9b87d02115'})
$check=@'
const fs=require('fs'),a=require('assert/strict'),c=require('crypto'),cp=require('child_process');
const h=b=>'sha256:'+c.createHash('sha256').update(b).digest('hex');
a.equal(process.getuid(),65532);a.equal(process.arch,'x64');
const s=fs.statSync('/tmp');a.equal(s.uid,65532);a.equal(s.mode&0o777,0o700);
fs.mkdirSync('/tmp/scientific');fs.writeFileSync('/tmp/scientific/test','ok',{flag:'wx'});
a.throws(()=>fs.writeFileSync('/app/should-not-write','no'));
const m=JSON.parse(fs.readFileSync('/app/runtime.json'));a.equal(h(fs.readFileSync('/app/worker.cjs')),m.bundle_sha256);
if(m.scientific_execution_version){
 a.equal(h(fs.readFileSync('/app/worker/AdaptiveRho.Worker.dll')),m.worker_dll_sha256);
 const names=fs.readdirSync('/app/worker').filter(n=>n.endsWith('.dll')).sort();
 a.equal(h(Buffer.from(names.map(n=>n+':'+h(fs.readFileSync('/app/worker/'+n)).slice(7)).join('\n'))).slice(7),m.assembly_hash);
 a.equal(cp.execFileSync('/usr/share/dotnet/dotnet',['/app/worker/AdaptiveRho.Worker.dll','--health'],{timeout:30000}).toString().trim(),'healthy');
}else{
 a.equal(h(fs.readFileSync('/app/generator/AdaptiveRho.Cli.dll')),m.generator_dll_sha256);
 cp.execFileSync('/usr/local/bin/python',['-I','-c','import numpy,scipy,torch,onnxruntime,tempfile; f=tempfile.TemporaryFile(); f.write(b"ok")'],{timeout:60000});
}
console.log('scratch_runtime_identity_pass');
'@
foreach($base in $bases){
 $observed=& docker image inspect $base.digest --format '{{.Id}}'
 if($LASTEXITCODE -or $observed -ne $base.digest){throw 'Verified local base image absent; no pull or replacement'}
 $name='scientific-scratch-'+$base.kind+'-'+[Guid]::NewGuid().ToString('N')
 $build=Join-Path $taskRoot "artifacts/step14b/$name"
 New-Item -ItemType Directory -Path $build | Out-Null
 Copy-Item (Join-Path $taskRoot 'containers/Dockerfile.scientific-scratch') (Join-Path $build 'Dockerfile')
 $baseTag="adaptive-rho-scientific-base:$name"
 & docker tag $base.digest $baseTag
 if($LASTEXITCODE){throw 'Local exact base tag failed'}
 & docker build --network none --pull=false --build-arg "VERIFIED_IMAGE=$baseTag" --tag "adaptive-rho-scientific:$name" --iidfile (Join-Path $build 'image-id.txt') $build
 if($LASTEXITCODE){throw 'Scratch image build failed'}
 $image=(Get-Content (Join-Path $build 'image-id.txt') -Raw).Trim()
 $info=& docker image inspect $image | ConvertFrom-Json
 if($LASTEXITCODE -or $info[0].Config.User -ne '65532:65532'
   -or (@($info[0].Config.Volumes.PSObject.Properties.Name) -join ',') -ne '/tmp'){throw 'Scratch image metadata mismatch'}
 # Anonymous Docker volume copies image permissions. No tmpfs/host mount hiding
 # permission defects. --rm removes only this run's anonymous volume/container.
 & docker run --rm --pull never --network none --read-only --cpus 1 --memory 2g --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges --volume /tmp --entrypoint node $image -e $check
 if($LASTEXITCODE){throw 'Scratch runtime failed'}
 $proof=@{image=$image;baseIndexDigest=$base.digest;kind=$base.kind;awsCalls=0;scratch='PASS';appReadOnly='PASS';runtimeIdentity='PASS';nonRoot='PASS';
  dockerfileSha256=(Get-FileHash (Join-Path $build 'Dockerfile')).Hash.ToLowerInvariant();verifiedAt=[DateTime]::UtcNow.ToString('o')}
 [IO.File]::WriteAllText((Join-Path $build 'local-verification.json'),($proof|ConvertTo-Json))
 Write-Output "SCIENTIFIC_SCRATCH_LOCAL_PASS $build"
}
