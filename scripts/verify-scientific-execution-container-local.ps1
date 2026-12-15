[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^scientific-(scratch-)?execution-[a-f0-9]{32}$')][string]$BuildName)
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
$buildRoot=Join-Path $taskRoot "artifacts/step14b/$BuildName"
$image=(Get-Content (Join-Path $buildRoot 'image-id.txt') -Raw).Trim()
if($image -notmatch '^sha256:[a-f0-9]{64}$'){throw 'Invalid image identity'}
$runRoot=Join-Path $taskRoot ('artifacts/step14b/container-execution-'+[Guid]::NewGuid().ToString('N'))
$inputRoot=Join-Path $taskRoot 'artifacts/step14b/epoch-scientific-rkJBpB/count-2-partition-1/execution-ohjC9V'
$context=Get-Content (Join-Path $inputRoot 'artifacts/input/context.json') -Raw | ConvertFrom-Json
if([int]$context.modulus -gt 4096 -or [int]$context.subgroup_order -gt 4096){throw 'Only tiny runtime parity fixture allowed'}
New-Item -ItemType Directory -Path (Join-Path $runRoot 'artifacts/input') -Force | Out-Null
Copy-Item (Join-Path $inputRoot 'run.json') (Join-Path $runRoot 'run.json')
Copy-Item (Join-Path $inputRoot 'artifacts/input/context.json') (Join-Path $runRoot 'artifacts/input/context.json')
Copy-Item (Join-Path $inputRoot 'artifacts/input/policy.json') (Join-Path $runRoot 'artifacts/input/policy.json')
$check=@'
const fs=require('fs'),c=require('crypto'),a=require('assert/strict');
const h=b=>c.createHash('sha256').update(b).digest('hex'),m=JSON.parse(fs.readFileSync('/app/runtime.json'));
a.equal(process.getuid(),65532);a.equal(process.arch,'x64');
a.equal('sha256:'+h(fs.readFileSync('/app/worker/AdaptiveRho.Worker.dll')),m.worker_dll_sha256);
const names=fs.readdirSync('/app/worker').filter(n=>n.endsWith('.dll')).sort();
a.equal(h(Buffer.from(names.map(n=>n+':'+h(fs.readFileSync('/app/worker/'+n))).join('\n'))),m.assembly_hash);
a.equal('sha256:'+h(fs.readFileSync('/app/worker.cjs')),m.bundle_sha256);
console.log('execution_image_identity_pass');
'@
& docker run --rm --pull never --network none --read-only --cpus 1 --memory 2g --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges --entrypoint node $image -e $check
if($LASTEXITCODE){throw 'Container runtime inventory failed'}
$scratchArgs=@('--tmpfs','/tmp:rw,nosuid,size=128m')
if($BuildName.StartsWith('scientific-scratch-')){$scratchArgs=@('--volume','/tmp')}
& docker run --rm --pull never --network none --read-only --cpus 1 --memory 2g --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges @scratchArgs --mount "type=bind,src=$runRoot,dst=/work" --entrypoint /usr/bin/timeout $image 75 /usr/share/dotnet/dotnet /app/worker/AdaptiveRho.Worker.dll run /work/run.json --workspace /work --timeout-seconds 60
if($LASTEXITCODE){throw 'Container C# known-answer execution failed'}
$verify=@'
import json,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from adaptive_rho.spectral.evaluator import CurveContext,multiply
root=Path(sys.argv[2]);c=json.loads((root/'artifacts/input/context.json').read_text());r=json.loads((root/'artifacts/output/result.json').read_text())
g=CurveContext.from_document(c);assert r['verified'];x=int(r['discrete_log']);assert 0<=x<g.q
assert multiply(g.generator,x,g.p,g.a)==(int(c['target']['x']),int(c['target']['y']))
print(json.dumps({'container_execution':True,'equation_verified':True,'aws_calls':0,'note':'local in-memory DP runtime smoke, not shared/cloud pipeline acceptance'}))
'@
& (Join-Path $taskRoot '.venv/Scripts/python.exe') -I -c $verify (Join-Path $taskRoot 'python') $runRoot
if($LASTEXITCODE){throw 'Independent equation verification failed'}
[IO.File]::WriteAllText((Join-Path $runRoot 'verification.json'),(@{image=$image;inventory='PASS';knownAnswer='PASS';independentEquation='PASS';awsCalls=0;sharedDp=$false}|ConvertTo-Json))
Write-Output "CONTAINER_EXECUTION_PASS $runRoot"
