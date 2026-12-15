[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$runName = 'durable-' + [Guid]::NewGuid().ToString('N')
$dataRoot = Join-Path $taskRoot "artifacts/step14a/$runName"
$containerName = 'adaptive-rho-' + $runName
$image = 'sha256:ff89bd48ff32cd8d9be5fee8873b65b8854dc408f1afe881be6eb00247bc0dab'
New-Item -ItemType Directory -Path $dataRoot | Out-Null
Push-Location (Join-Path $taskRoot 'infra')
try {
    & docker run --detach --name $containerName --pull never --cpus 1 --memory 1g --pids-limit 256 --read-only --cap-drop ALL --security-opt no-new-privileges --publish '127.0.0.1::8000' --tmpfs '/tmp:rw,exec,nosuid,size=64m' --mount "type=bind,src=$dataRoot,dst=/data" $image '-Djava.library.path=./DynamoDBLocal_lib' -jar DynamoDBLocal.jar -sharedDb -dbPath /data
    if ($LASTEXITCODE -ne 0) { throw 'Local DynamoDB startup failed' }
    $binding = & docker port $containerName 8000
    if ($LASTEXITCODE -ne 0 -or $binding -notmatch '^127\.0\.0\.1:[0-9]+$') { throw 'Unexpected emulator binding' }
    $endpoint = 'http://' + $binding
    & node --import tsx scripts/verify-durable-execution.ts $endpoint (Join-Path $dataRoot 'evidence.json')
    if ($LASTEXITCODE -ne 0) { throw 'Durable execution test failed' }
    & docker restart $containerName
    if ($LASTEXITCODE -ne 0) { throw 'Emulator restart failed' }
    $binding = & docker port $containerName 8000
    if ($LASTEXITCODE -ne 0 -or $binding -notmatch '^127\.0\.0\.1:[0-9]+$') { throw 'Unexpected restarted emulator binding' }
    $endpoint = 'http://' + $binding
    & node --import tsx scripts/verify-durable-execution.ts $endpoint (Join-Path $dataRoot 'restart-evidence.json') resume
    if ($LASTEXITCODE -ne 0) { throw 'Durable restart test failed' }
    Write-Output "STEP14A_DURABLE_VERIFIED $runName"
}
finally {
    & docker stop $containerName
    Pop-Location
}
