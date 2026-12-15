[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
$buildName='scientific-execution-'+[Guid]::NewGuid().ToString('N')
$buildRoot=Join-Path $taskRoot "artifacts/step14b/$buildName"
New-Item -ItemType Directory -Path $buildRoot | Out-Null
Push-Location $taskRoot
try {
 foreach($base in @('node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5','mcr.microsoft.com/dotnet/aspnet:8.0-bookworm-slim@sha256:9a464e9a7e8c6144631020975f703c89034fe386417cb740620df69c2c6cfe24')) {
  & docker image inspect $base --format '{{.Id}}'
  if($LASTEXITCODE){throw 'Pinned base absent; no pull attempted'}
 }
 & dotnet restore src/AdaptiveRho.Worker/AdaptiveRho.Worker.csproj --locked-mode
 if($LASTEXITCODE){throw 'Locked worker restore failed'}
 & dotnet publish src/AdaptiveRho.Worker/AdaptiveRho.Worker.csproj -c Release --no-restore -o (Join-Path $buildRoot 'worker')
 if($LASTEXITCODE){throw 'Worker publish failed'}
 Push-Location infra
 try {
  & ./node_modules/.bin/esbuild lib/scientific-execution-main-v2.ts --bundle --platform=node --target=node22 --format=cjs ('--outfile='+(Join-Path $buildRoot 'worker.cjs'))
  if($LASTEXITCODE){throw 'Execution bundle failed'}
  $assembly=& node --import tsx -e "require('./lib/scientific-dp-scope-v2.ts').scientificAssemblyHashV2(process.argv[1]).then(console.log).catch(()=>process.exit(1));" (Join-Path $buildRoot 'worker/AdaptiveRho.Worker.dll')
  if($LASTEXITCODE -or $assembly -notmatch '^[a-f0-9]{64}$'){throw 'Assembly inventory failed'}
 } finally {Pop-Location}
 $manifest=[ordered]@{scientific_execution_version='14B.scientific-execution.2';code_revision=(& git rev-parse HEAD).Trim();
  worker_dll_sha256='sha256:'+(Get-FileHash (Join-Path $buildRoot 'worker/AdaptiveRho.Worker.dll')).Hash.ToLowerInvariant();
  assembly_hash=$assembly;bundle_sha256='sha256:'+(Get-FileHash (Join-Path $buildRoot 'worker.cjs')).Hash.ToLowerInvariant();
  revision_note='HEAD is baseline only; inventory identifies actual working-tree build bytes'}
 [IO.File]::WriteAllText((Join-Path $buildRoot 'runtime.json'),($manifest|ConvertTo-Json))
 Copy-Item containers/Dockerfile.scientific-execution (Join-Path $buildRoot 'Dockerfile')
 $inventory=@(Get-ChildItem -LiteralPath $buildRoot -File -Recurse | Sort-Object FullName | ForEach-Object {
  @{path=[IO.Path]::GetRelativePath($buildRoot,$_.FullName);sha256=(Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant()}})
 [IO.File]::WriteAllText((Join-Path $buildRoot 'build-inventory.json'),($inventory|ConvertTo-Json -Depth 4))
 & docker build --network none --pull=false --tag "adaptive-rho-scientific:$buildName" --iidfile (Join-Path $buildRoot 'image-id.txt') $buildRoot
 if($LASTEXITCODE){throw 'Execution image build failed'}
 $image=(Get-Content (Join-Path $buildRoot 'image-id.txt') -Raw).Trim()
 & docker run --rm --pull never --network none --read-only --cpus 1 --memory 2g --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges --entrypoint /usr/share/dotnet/dotnet $image --list-runtimes
 if($LASTEXITCODE){throw 'Dotnet runtime check failed'}
 & docker run --rm --pull never --network none --read-only --cpus 1 --memory 2g --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges $image
 if($LASTEXITCODE -ne 1){throw 'Unassigned image must fail closed'}
 [IO.File]::WriteAllText((Join-Path $buildRoot 'local-verification.json'),(@{dotnet='PASS';unassignedExitCode=1;awsCalls=0}|ConvertTo-Json))
 Write-Output "SCIENTIFIC_EXECUTION_LOCAL_IMAGE_PASS $buildRoot"
}finally{Pop-Location}
