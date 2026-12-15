[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$runName = 'portable-' + [Guid]::NewGuid().ToString('N')
$runRoot = Join-Path $taskRoot "artifacts/step14a/$runName"
$publishRoot = Join-Path $runRoot 'runtime'
$hostRoot = Join-Path $runRoot 'host'
$containerRoot = Join-Path $runRoot 'container'
# Existing local image only: never pull, publish or change the Step 12 tag.
$expectedImageId = 'sha256:47b3dcde251d093bfa0ea950e615311ed1e811164f6f96978556a0a4ac34308c'
$imageId = & docker image inspect $expectedImageId --format '{{.Id}}'
if ($LASTEXITCODE -ne 0 -or $imageId -ne $expectedImageId) { throw 'Pinned local runtime image unavailable or mismatched' }
New-Item -ItemType Directory -Path $publishRoot -Force | Out-Null
Push-Location $taskRoot
try {
    & dotnet restore src/AdaptiveRho.Worker/AdaptiveRho.Worker.csproj --locked-mode
    if ($LASTEXITCODE -ne 0) { throw 'Worker locked restore failed' }
    & dotnet publish src/AdaptiveRho.Worker/AdaptiveRho.Worker.csproj -c Release --no-restore -o $publishRoot
    if ($LASTEXITCODE -ne 0) { throw 'Worker publish failed' }
    $configuration = Get-Content configs/parallel/step10-smoke.json -Raw | ConvertFrom-Json
    $contextSource = Join-Path $taskRoot $configuration.context_path
    $policySource = Join-Path $taskRoot $configuration.selected_policy_path
    $configuration.experiment_id = 'step14a-container-parity'
    $configuration.runner_version = 'step14a.1'
    $configuration.context_path = 'artifacts/input/context.json'
    $configuration.selected_policy_path = 'artifacts/input/policy.json'
    $configuration.output_root = 'artifacts/output'
    $configuration.worker_count = 2
    foreach ($workspaceRoot in @($hostRoot, $containerRoot)) {
        New-Item -ItemType Directory -Path (Join-Path $workspaceRoot 'artifacts/input'), (Join-Path $workspaceRoot 'artifacts/output') -Force | Out-Null
        Copy-Item -LiteralPath $contextSource -Destination (Join-Path $workspaceRoot 'artifacts/input/context.json')
        Copy-Item -LiteralPath $policySource -Destination (Join-Path $workspaceRoot 'artifacts/input/policy.json')
        [IO.File]::WriteAllText((Join-Path $workspaceRoot 'run.json'), ($configuration | ConvertTo-Json -Depth 20))
    }
    $workerDll = Join-Path $publishRoot 'AdaptiveRho.Worker.dll'
    & dotnet $workerDll run (Join-Path $hostRoot 'run.json') --workspace $hostRoot --timeout-seconds 60
    if ($LASTEXITCODE -ne 0) { throw 'Portable host worker failed' }
    $outputRoot = Join-Path $containerRoot 'artifacts/output'
    & docker run --rm --pull never --network none --cpus 1 --memory 512m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs '/tmp:rw,nosuid,size=64m' --mount "type=bind,src=$publishRoot,dst=/portable-worker,readonly" --mount "type=bind,src=$containerRoot,dst=/job,readonly" --mount "type=bind,src=$outputRoot,dst=/job/artifacts/output" $imageId dotnet /portable-worker/AdaptiveRho.Worker.dll run /job/run.json --workspace /job --timeout-seconds 60
    if ($LASTEXITCODE -ne 0) { throw 'Container-native worker failed; preserve artifacts for diagnosis' }
    $hostResult = Get-Content (Join-Path $hostRoot 'artifacts/output/result.json') -Raw | ConvertFrom-Json
    $containerResult = Get-Content (Join-Path $outputRoot 'result.json') -Raw | ConvertFrom-Json
    if (-not $hostResult.verified -or -not $containerResult.verified -or $containerResult.discrete_log -ne '203') { throw 'Known-answer result failed' }
    $hostManifest = (Get-FileHash (Join-Path $hostRoot 'artifacts/output/manifest.json') -Algorithm SHA256).Hash
    $containerManifest = (Get-FileHash (Join-Path $outputRoot 'manifest.json') -Algorithm SHA256).Hash
    if ($hostManifest -ne $containerManifest -or $hostResult.logical_signature -ne $containerResult.logical_signature) { throw 'Host/container logical parity failed' }
    foreach ($workspaceRoot in @($hostRoot, $containerRoot)) {
        $resultPath = Join-Path $workspaceRoot 'artifacts/output/result.json'
        $manifest = Get-Content (Join-Path $workspaceRoot 'artifacts/output/manifest.json') -Raw | ConvertFrom-Json
        $resultHash = 'sha256:' + (Get-FileHash $resultPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($manifest.result_sha256 -cne $resultHash -or $manifest.runner_version -ne 'step14a.1') { throw 'Manifest/result linkage failed' }
        if ([IO.File]::ReadAllBytes($resultPath) -contains 13) { throw 'Portable result contains CR bytes' }
    }
    $evidence = [ordered]@{ schema_version = '1.0.0'; run_name = $runName; execution = 'container-native-with-mounted-published-runtime';
        runtime_image = $imageId; worker_dll_sha256 = (Get-FileHash $workerDll -Algorithm SHA256).Hash.ToLowerInvariant();
        config_sha256 = (Get-FileHash (Join-Path $hostRoot 'run.json') -Algorithm SHA256).Hash.ToLowerInvariant();
        context_sha256 = (Get-FileHash $contextSource -Algorithm SHA256).Hash.ToLowerInvariant();
        policy_sha256 = (Get-FileHash $policySource -Algorithm SHA256).Hash.ToLowerInvariant();
        logical_signature = $hostResult.logical_signature; manifest_sha256 = $hostManifest.ToLowerInvariant();
        discrete_log = $containerResult.discrete_log; verified = $true; network = 'none'; timeout_seconds = 60;
        limitation = 'Mounted publish output, not a new self-contained image or distributed AWS execution.' }
    [IO.File]::WriteAllText((Join-Path $runRoot 'evidence.json'), ($evidence | ConvertTo-Json -Depth 10))
    Write-Output "STEP14A_CONTAINER_PARITY_PASSED $runName"
}
finally { Pop-Location }
