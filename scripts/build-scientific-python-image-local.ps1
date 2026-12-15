[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$buildName = 'scientific-python-' + [Guid]::NewGuid().ToString('N')
$buildRoot = Join-Path $taskRoot "artifacts/step14b/$buildName"
New-Item -ItemType Directory -Path $buildRoot | Out-Null
Push-Location $taskRoot
try {
    $recorded = Get-Content artifacts/local/images.json -Raw | ConvertFrom-Json
    $expectedBase = ($recorded.images | Where-Object name -eq 'adaptive-rho-model:step12').digest
    if (-not $expectedBase) { $expectedBase = ($recorded.images | Where-Object name -eq 'adaptive-rho-spectral:step12').digest }
    if ($expectedBase -notmatch '^sha256:[a-f0-9]{64}$') { throw 'Step12 dependency evidence missing' }
    $pythonBase = (& docker image inspect $expectedBase --format '{{.Id}}').Trim()
    if ($LASTEXITCODE -or $pythonBase -notmatch '^sha256:[a-f0-9]{64}$') { throw 'Verified local Python dependency image required' }
    if ($pythonBase -ne $expectedBase) { throw 'Python dependency image differs from Step12 evidence' }
    $baseTag = "adaptive-rho-scientific-base:$buildName"
    & docker tag $pythonBase $baseTag
    if ($LASTEXITCODE) { throw 'Cannot create unique local dependency reference' }
    & dotnet restore src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj --locked-mode
    if ($LASTEXITCODE) { throw 'CLI locked restore failed' }
    & dotnet publish src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj -c Release --no-restore -o (Join-Path $buildRoot 'generator')
    if ($LASTEXITCODE) { throw 'CLI publish failed' }
    Push-Location infra
    try {
        & ./node_modules/.bin/esbuild lib/scientific-python-main-v2.ts --bundle --platform=node --target=node22 --format=cjs ('--outfile=' + (Join-Path $buildRoot 'worker.cjs'))
        if ($LASTEXITCODE) { throw 'Scientific bundle failed' }
    } finally { Pop-Location }
    Copy-Item python (Join-Path $buildRoot 'python') -Recurse
    Copy-Item schemas (Join-Path $buildRoot 'schemas') -Recurse
    $manifest = [ordered]@{
        scientific_python_version = '14B.scientific-python.2'
        code_revision = (& git rev-parse HEAD).Trim()
        generator_dll_sha256 = 'sha256:' + (Get-FileHash (Join-Path $buildRoot 'generator/AdaptiveRho.Cli.dll')).Hash.ToLowerInvariant()
        bundle_sha256 = 'sha256:' + (Get-FileHash (Join-Path $buildRoot 'worker.cjs')).Hash.ToLowerInvariant()
        python_dependency_image = $pythonBase
        revision_note = 'HEAD is a baseline only; build inventory records actual working-tree bytes'
    }
    [IO.File]::WriteAllText((Join-Path $buildRoot 'runtime.json'), ($manifest | ConvertTo-Json))
    Copy-Item containers/Dockerfile.scientific-python (Join-Path $buildRoot 'Dockerfile')
    $inventory = @(Get-ChildItem -LiteralPath $buildRoot -File -Recurse | Sort-Object FullName | ForEach-Object {
        @{ path = [IO.Path]::GetRelativePath($buildRoot, $_.FullName); sha256 = (Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant() }
    })
    [IO.File]::WriteAllText((Join-Path $buildRoot 'build-inventory.json'), ($inventory | ConvertTo-Json -Depth 4))
    & docker build --network none --pull=false --build-arg "PYTHON_RUNTIME=$baseTag" --tag "adaptive-rho-scientific:$buildName" --iidfile (Join-Path $buildRoot 'image-id.txt') $buildRoot
    if ($LASTEXITCODE) { throw 'Scientific image build failed' }
    # No network or AWS credentials, bounded local import/runtime check only.
    & docker run --rm --network none --read-only --cpus 1 --memory 2g --tmpfs '/tmp:rw,noexec,nosuid,size=128m' --entrypoint /usr/local/bin/python "adaptive-rho-scientific:$buildName" -I -c "import numpy,scipy,torch,onnxruntime; import sys; sys.path.insert(0,'/app/python'); import adaptive_rho.scientific_generation_worker_v2; print('scientific_imports_pass')"
    if ($LASTEXITCODE) { throw 'Scientific imports failed' }
    & docker run --rm --network none --read-only --cpus 1 --memory 2g --entrypoint /usr/share/dotnet/dotnet "adaptive-rho-scientific:$buildName" --list-runtimes
    if ($LASTEXITCODE) { throw 'Scientific dotnet runtime failed' }
    & docker run --rm --network none --read-only --cpus 1 --memory 2g "adaptive-rho-scientific:$buildName"
    if ($LASTEXITCODE -ne 1) { throw 'Unassigned image must fail closed' }
    [IO.File]::WriteAllText((Join-Path $buildRoot 'local-verification.json'), (@{ imports = 'PASS'; dotnet = 'PASS'; unassignedExitCode = 1; awsCalls = 0 } | ConvertTo-Json))
    Write-Output "SCIENTIFIC_LOCAL_IMAGE_PASS $buildRoot"
} finally { Pop-Location }
