[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$name='pilot-release-'+[Guid]::NewGuid().ToString('N')
$out=Join-Path $root "artifacts/pre-pilot/$name"
New-Item -ItemType Directory -Path $out | Out-Null
Push-Location $root
try {
  $recorded=Get-Content artifacts/local/images.json -Raw | ConvertFrom-Json
  $expected=($recorded.images|Where-Object name -eq 'adaptive-rho-model:step12').digest
  if(-not $expected){$expected=($recorded.images|Where-Object name -eq 'adaptive-rho-spectral:step12').digest}
  if($expected -notmatch '^sha256:[a-f0-9]{64}$'){throw 'Verified Step12 Python dependency missing'}
  $base=(& docker image inspect $expected --format '{{.Id}}').Trim()
  if($LASTEXITCODE -or $base -ne $expected){throw 'Pinned Python base is unavailable or changed'}
  $baseTag="adaptive-rho-pilot-base:$name";& docker tag $base $baseTag;if($LASTEXITCODE){throw 'Cannot tag pinned base'}
  & dotnet restore src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj --locked-mode;if($LASTEXITCODE){throw 'Locked CLI restore failed'}
  $revision=(& git rev-parse HEAD).Trim();if($revision -notmatch '^[a-f0-9]{40}$'){throw 'Git baseline unavailable'}
  foreach($kind in @('python','execution')){
    $build=Join-Path $out $kind;New-Item -ItemType Directory -Path $build | Out-Null
    & dotnet publish src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj -c Release --no-restore -o (Join-Path $build 'generator')
    if($LASTEXITCODE){throw 'CLI publish failed'}
    Push-Location infra
    try {& ./node_modules/.bin/esbuild "lib/pilot-$kind-main-v1.ts" --bundle --platform=node --target=node22 --format=cjs ('--outfile='+(Join-Path $build 'worker.cjs'));if($LASTEXITCODE){throw 'Pilot bundle failed'}}
    finally{Pop-Location}
    Copy-Item python (Join-Path $build 'python') -Recurse;Copy-Item schemas (Join-Path $build 'schemas') -Recurse
    $manifest=[ordered]@{code_revision=$revision;generator_dll_sha256='sha256:'+(Get-FileHash (Join-Path $build 'generator/AdaptiveRho.Cli.dll')).Hash.ToLowerInvariant();bundle_sha256='sha256:'+(Get-FileHash (Join-Path $build 'worker.cjs')).Hash.ToLowerInvariant();python_dependency_image=$base;revision_note='HEAD is baseline; build inventory pins working-tree bytes'}
    if($kind -eq 'python'){$manifest['pilot_python_version']='pre-pilot.python.1'}else{$manifest['pilot_execution_version']='pre-pilot.execution.1'}
    [IO.File]::WriteAllText((Join-Path $build 'runtime.json'),($manifest|ConvertTo-Json))
    Copy-Item "containers/Dockerfile.pilot-$kind" (Join-Path $build 'Dockerfile')
    $inventory=@(Get-ChildItem -LiteralPath $build -File -Recurse|Sort-Object FullName|ForEach-Object{@{path=[IO.Path]::GetRelativePath($build,$_.FullName);sha256=(Get-FileHash $_.FullName).Hash.ToLowerInvariant()}})
    [IO.File]::WriteAllText((Join-Path $build 'build-inventory.json'),($inventory|ConvertTo-Json -Depth 4))
    $tag="adaptive-rho-pilot-$kind`:$name";& docker build --network none --pull=false --build-arg "PYTHON_RUNTIME=$baseTag" --tag $tag --iidfile (Join-Path $build 'image-id.txt') $build
    if($LASTEXITCODE){throw "Pilot $kind image build failed"}
    $image=(Get-Content (Join-Path $build 'image-id.txt') -Raw).Trim();if($image -notmatch '^sha256:[a-f0-9]{64}$'){throw 'Invalid image ID'}
    & docker run --rm --pull never --network none --read-only --cpus 1 --memory 2g --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges --entrypoint /usr/local/bin/python $image -I -c "import numpy,scipy,torch,onnxruntime;import sys;sys.path.insert(0,'/app/python');import adaptive_rho.pilot.cloud_reduction,adaptive_rho.pilot_cloud_validator;print('pilot_imports_pass')"
    if($LASTEXITCODE){throw 'Pilot Python import smoke failed'}
    & docker run --rm --pull never --network none --read-only --cpus 1 --memory 2g --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges $image
    if($LASTEXITCODE -ne 1){throw 'Unassigned pilot image must fail closed'}
    [IO.File]::WriteAllText((Join-Path $build 'local-verification.json'),(@{imports='PASS';unassignedExitCode=1;awsCalls=0;imageId=$image}|ConvertTo-Json))
  }
  $summary=[ordered]@{schema_version='pilot-local-images.1';directory=[IO.Path]::GetRelativePath($root,$out).Replace('\','/');python_image=(Get-Content (Join-Path $out 'python/image-id.txt') -Raw).Trim();execution_image=(Get-Content (Join-Path $out 'execution/image-id.txt') -Raw).Trim();published=$false;aws_calls=0}
  [IO.File]::WriteAllText((Join-Path $out 'summary.json'),($summary|ConvertTo-Json));$summary|ConvertTo-Json -Compress
}finally{Pop-Location}
