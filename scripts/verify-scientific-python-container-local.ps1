[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^scientific-(scratch-)?python-[a-f0-9]{32}$')][string]$BuildName)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$buildRoot = Join-Path $root "artifacts/step14b/$BuildName"
$image = (Get-Content (Join-Path $buildRoot 'image-id.txt') -Raw).Trim()
if ($image -notmatch '^sha256:[a-f0-9]{64}$') { throw 'Invalid recorded image' }
$runRoot = Join-Path $root ('artifacts/step14b/container-generation-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $runRoot | Out-Null
$settings = Get-Content (Join-Path $root 'configs/generation/step06-smoke.json') -Raw | ConvertFrom-Json
$settings.experiment_id = 'v2-container-generation'
$settings.r_values = @(8)
$settings.pool_size_per_context_per_r = 4
$settings.output_root = 'artifacts/generation'
[IO.File]::WriteAllText((Join-Path $runRoot 'stage-settings.json'), ($settings | ConvertTo-Json -Depth 8))
$program = @'
import json,sys,subprocess
from pathlib import Path
sys.path.insert(0,'/app/python')
from adaptive_rho.scientific_generation_worker_v2 import run
subprocess.run(['/usr/share/dotnet/dotnet','/app/generator/AdaptiveRho.Cli.dll','generate-worker','/work/stage-settings.json','--workspace','/work'],check=True,timeout=60)
r=run(Path('/work'),Path('/work/stage-settings.json'))
assert r['candidate_rows']==40
print(json.dumps(r))
'@
$scratchArgs=@('--tmpfs','/tmp:rw,nosuid,size=128m')
if($BuildName.StartsWith('scientific-scratch-')){$scratchArgs=@('--volume','/tmp')}
& docker run --rm --pull never --network none --read-only --cpus 1 --memory 2g --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges @scratchArgs --mount "type=bind,src=$runRoot,dst=/work" --workdir /work --entrypoint /usr/bin/timeout $image 90 /usr/local/bin/python -I -c $program
if ($LASTEXITCODE) { throw 'Container generation/parity failed' }
Write-Output "CONTAINER_GENERATION_PASS $runRoot"
