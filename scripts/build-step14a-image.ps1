[CmdletBinding()]
param([switch]$EpochWorker)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$runName = 'image-' + [Guid]::NewGuid().ToString('N')
$buildRoot = Join-Path $taskRoot "artifacts/step14a/$runName"
New-Item -ItemType Directory -Path $buildRoot | Out-Null
Push-Location $taskRoot
try {
    & dotnet restore src/AdaptiveRho.Worker/AdaptiveRho.Worker.csproj --locked-mode
    if ($LASTEXITCODE -ne 0) { throw 'Locked restore failed' }
    & dotnet publish src/AdaptiveRho.Worker/AdaptiveRho.Worker.csproj -c Release --no-restore -o (Join-Path $buildRoot 'worker')
    if ($LASTEXITCODE -ne 0) { throw 'Worker publish failed' }
    Push-Location infra
    try {
        & ./node_modules/.bin/esbuild lib/cloud-worker-main.ts --bundle --platform=node --target=node22 --format=cjs ('--outfile=' + (Join-Path $buildRoot 'worker.cjs'))
        if ($LASTEXITCODE -ne 0) { throw 'Worker bundling failed' }
    } finally { Pop-Location }
    $revision = (& git rev-parse HEAD).Trim()
    $manifest = @{ code_revision = $revision; worker_dll_sha256 = 'sha256:' + (Get-FileHash (Join-Path $buildRoot 'worker/AdaptiveRho.Worker.dll')).Hash.ToLowerInvariant() }
    if ($EpochWorker) { $manifest.epoch_worker_version = '14B.epoch-worker.1' }
    [IO.File]::WriteAllText((Join-Path $buildRoot 'runtime.json'), ($manifest | ConvertTo-Json))
    Copy-Item containers/Dockerfile.execution (Join-Path $buildRoot 'Dockerfile')
    & docker build --network none --pull=false --tag "adaptive-rho-execution:$runName" --iidfile (Join-Path $buildRoot 'image-id.txt') $buildRoot
    if ($LASTEXITCODE -ne 0) { throw 'Execution image build failed' }
    Write-Output "STEP14A_IMAGE_BUILT $buildRoot"
} finally { Pop-Location }
