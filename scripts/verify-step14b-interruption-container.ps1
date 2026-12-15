[CmdletBinding()]
param([string]$LocalEmulatorName='', [string]$LocalEndpoint='')
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$image = 'sha256:2621aacf8271500190ad427c0bf30f77f61a90226b6dc2f04cbc2fad5c8fc185'
& docker image inspect $image --format '{{.Id}}'
if ($LASTEXITCODE) { throw 'Pinned local image unavailable; do not pull' }
$run = 'window-' + [Guid]::NewGuid().ToString('N')
$runRoot = Join-Path $taskRoot "artifacts/step14b/$run"
$validation = Join-Path $runRoot 'validation'
New-Item -ItemType Directory -Path $validation | Out-Null
$bundle = Get-Content (Join-Path $taskRoot 'artifacts/step14b/interrupt-packet-20260911/scientific-input.json') -Raw | ConvertFrom-Json
$bundle.experiment_id = 'step14b-interrupt-local-container'
[IO.File]::WriteAllText((Join-Path $validation 'input.json'), ($bundle | ConvertTo-Json -Depth 30))
$spec = @{ version = 'local-interruption-container-v1'; runtime_image = $image;
    code_revision = $bundle.code_revision;
    input_sha256 = 'sha256:' + (Get-FileHash (Join-Path $validation 'input.json')).Hash.ToLowerInvariant();
    worker_dll_sha256 = 'sha256:0f5fc6cd0afacc63b0a27f25e3b45b32ba1dacfae378396db6f291bfc6c3ea18' }
if($LocalEmulatorName){
    if($LocalEmulatorName -notmatch '^adaptive-rho-real-window-[a-f0-9]{32}$' -or $LocalEndpoint -notmatch '^http://127\.0\.0\.1:[0-9]+$'){throw 'Invalid local emulator scope'}
    $spec.lease_transport='dynamodb-local'
}
[IO.File]::WriteAllText((Join-Path $validation 'spec.json'), ($spec | ConvertTo-Json))
Push-Location (Join-Path $taskRoot 'infra')
try {
    & ./node_modules/.bin/esbuild scripts/verify-interruption-container-entry.ts --bundle --platform=node --target=node22 --format=cjs ('--outfile=' + (Join-Path $validation 'entry.cjs'))
    if ($LASTEXITCODE) { throw 'Local harness bundle failed' }
    if($LocalEmulatorName){
        & node --import tsx scripts/real-window-local-state.ts $LocalEndpoint (Join-Path $validation 'input.json') create
        if($LASTEXITCODE){throw 'Local real lease setup failed'}
    }
} finally { Pop-Location }
$records = @()
$modes=if($LocalEmulatorName){@('initial','replacement')}else{@('initial','replacement','timeout')}
$network=if($LocalEmulatorName){'container:'+$LocalEmulatorName}else{'none'}
foreach ($mode in $modes) {
    $name = "adaptive-rho-$run-$mode"
    $output = Join-Path $runRoot $mode
    New-Item -ItemType Directory -Path $output | Out-Null
    $created = $false
    try {
        if($LocalEmulatorName -and $mode -eq 'replacement'){
            Push-Location (Join-Path $taskRoot 'infra')
            try{& node --import tsx scripts/real-window-local-state.ts $LocalEndpoint (Join-Path $validation 'input.json') wait
                if($LASTEXITCODE){throw 'Actual lease expiry check failed'}}finally{Pop-Location}
        }
        $cid = & docker run -d --name $name --pull never --network $network --cpus 1 --memory 512m --pids-limit 128 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs '/tmp:rw,nosuid,size=128m' --mount "type=bind,src=$validation,dst=/validation,readonly" --mount "type=bind,src=$output,dst=/output" --entrypoint node $image /validation/entry.cjs $mode
        if ($LASTEXITCODE) { throw 'Local container creation failed' }
        $created = $true
        $until = [DateTime]::UtcNow.AddSeconds(75)
        $injected = $false
        do {
            $logs = (& docker logs $name 2>&1 | Out-String)
            if ($LASTEXITCODE) { throw 'Cannot read local container logs' }
            $state = (& docker inspect $name --format '{{json .State}}' | ConvertFrom-Json)
            if ($LASTEXITCODE) { throw 'Cannot inspect local container' }
            if ($mode -eq 'initial' -and -not $injected -and $logs.Contains('local_window_ready')) {
                # Exactly this newly created container; never match by broad label.
                & docker kill --signal SIGTERM $name
                if ($LASTEXITCODE) { throw 'Scoped signal failed' }
                $injected = $true
            }
            if (-not $state.Running) { break }
            Start-Sleep -Milliseconds 250
        } while ([DateTime]::UtcNow -lt $until)
        if ($state.Running) { throw 'Local verification deadline exceeded' }
        $logs = (& docker logs $name 2>&1 | Out-String)
        [IO.File]::WriteAllText((Join-Path $output 'container.log'), $logs)
        if ($mode -eq 'replacement') {
            if ($state.ExitCode -ne 0) { throw 'Replacement failed' }
            $proof = Get-Content (Join-Path $output 'evidence.json') -Raw | ConvertFrom-Json
            if (-not $proof.verified -or $proof.result -ne '203' -or $proof.executions -ne 1) { throw 'Replacement evidence invalid' }
        } else {
            $ended = @($logs -split "`n" | Where-Object { $_ -match '^\{"event":"local_window_ended"' } | ForEach-Object { $_ | ConvertFrom-Json })
            if ($state.ExitCode -ne 1 -or $ended.Count -ne 1 -or $ended[0].executions -ne 0 -or $ended[0].completed -or (Test-Path (Join-Path $output 'result-bundle.json'))) { throw 'Held attempt leaked computation or did not fail closed' }
            if ($mode -eq 'initial' -and (-not $injected -or -not $ended[0].cancelled)) { throw 'Signal not confirmed' }
            if ($mode -eq 'timeout' -and $ended[0].cancelled) { throw 'Timeout was actually cancellation' }
        }
        $records += @{ mode = $mode; exit_code = $state.ExitCode; sigterm_injected = $injected; container_id = $cid }
    } finally {
        if ($created) {
            # Exact owned container only; retain all bind-mounted evidence.
            & docker rm -f $name | Out-Null
            if ($LASTEXITCODE) { Write-Warning "Cleanup required for $name" }
        }
    }
}
if($LocalEmulatorName){
    Push-Location (Join-Path $taskRoot 'infra')
    try{& node --import tsx scripts/real-window-local-state.ts $LocalEndpoint (Join-Path $validation 'input.json') verify
        if($LASTEXITCODE){throw 'Real lease closure failed'}}finally{Pop-Location}
}
$evidence = @{ result = 'passed'; runtime_image = $image; network = $network; runs = $records;
    mounted_harness_sha256 = (Get-FileHash (Join-Path $validation 'entry.cjs')).Hash.ToLowerInvariant();
    spec_sha256 = (Get-FileHash (Join-Path $validation 'spec.json')).Hash.ToLowerInvariant();
    real_dynamodb_local_leases = [bool]$LocalEmulatorName;
    limitation = 'Real Linux signal and .NET computation; artifact/callback ports are doubles. Lease adapter is real only when real_dynamodb_local_leases=true. Not AWS/shared-Pollard recovery.' }
[IO.File]::WriteAllText((Join-Path $runRoot 'evidence.json'), ($evidence | ConvertTo-Json -Depth 10))
Write-Output "LOCAL_INTERRUPTION_CONTAINER_PASSED $runRoot"
