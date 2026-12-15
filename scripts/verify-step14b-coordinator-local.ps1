[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$runName = 'coordinator-local-' + [Guid]::NewGuid().ToString('N')
$dataRoot = Join-Path $taskRoot "artifacts/step14b/$runName"
$containerName = 'adaptive-rho-' + $runName
$image = 'sha256:ff89bd48ff32cd8d9be5fee8873b65b8854dc408f1afe881be6eb00247bc0dab'
$dll = Join-Path $taskRoot 'artifacts/step14a/image-59170039d56c484b9e1da0ce206138d0/worker/AdaptiveRho.Worker.dll'
$dotnet = (Get-Command dotnet -ErrorAction Stop).Source
$revision = '6d7b466af25e52d419254740b9fa75e9983b02d9'
if ((Get-FileHash -LiteralPath $dll -Algorithm SHA256).Hash.ToLowerInvariant() -ne '0f5fc6cd0afacc63b0a27f25e3b45b32ba1dacfae378396db6f291bfc6c3ea18') { throw 'Worker DLL identity changed' }
New-Item -ItemType Directory -Path $dataRoot | Out-Null
$created = $false
Push-Location (Join-Path $taskRoot 'infra')
try {
    & docker run --detach --name $containerName --pull never --cpus 1 --memory 1g --pids-limit 256 --read-only --cap-drop ALL --security-opt no-new-privileges --publish '127.0.0.1::8000' --tmpfs '/tmp:rw,exec,nosuid,size=64m' --mount "type=bind,src=$dataRoot,dst=/data" $image '-Djava.library.path=./DynamoDBLocal_lib' -jar DynamoDBLocal.jar -sharedDb -dbPath /data
    if ($LASTEXITCODE -ne 0) { throw 'Local emulator startup failed' }
    $created = $true
    $binding = & docker port $containerName 8000
    if ($LASTEXITCODE -ne 0 -or $binding -notmatch '^127\.0\.0\.1:[0-9]+$') { throw 'Unexpected loopback binding' }
    $endpoint = 'http://' + $binding
    # Creates distinguished-point table; actual .NET workers, shared proof and replay.
    & node --import tsx scripts/verify-shared-points.ts $endpoint $dotnet $dll $revision
    if ($LASTEXITCODE -ne 0) { throw 'Shared-points verification failed' }
    # Do not run the adversarial ledger fixture here: it intentionally leaves
    # occupied global slots. Create only a clean metadata table for this run.
    $setup = @'
const {DynamoDBClient,CreateTableCommand}=require('@aws-sdk/client-dynamodb');
const endpoint=process.argv[1];
if(!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint))throw new Error('loopback required');
const c=new DynamoDBClient({endpoint,region:'us-east-1',maxAttempts:1,credentials:{accessKeyId:'localtest',secretAccessKey:'localtest'}});
c.send(new CreateTableCommand({TableName:'adaptive-rho-dev-control-metadata',BillingMode:'PAY_PER_REQUEST',AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'},{AttributeName:'sk',AttributeType:'S'}],KeySchema:[{AttributeName:'pk',KeyType:'HASH'},{AttributeName:'sk',KeyType:'RANGE'}]})).then(()=>console.log('EMPTY_LOCAL_METADATA_READY')).catch(e=>{console.error(e.name);process.exitCode=1;}).finally(()=>c.destroy());
'@
    & node -e $setup $endpoint
    if ($LASTEXITCODE -ne 0) { throw 'Empty metadata setup failed' }
    foreach ($mode in @('normal', 'crash-retry')) {
        & node --import tsx scripts/verify-execution-coordinator.ts $endpoint $dotnet $dll $revision $mode
        if ($LASTEXITCODE -ne 0) { throw "Coordinator verification failed: $mode" }
    }
    Write-Output "STEP14B_LOCAL_COORDINATOR_VERIFIED $dataRoot"
}
finally {
    # Remove only this unique transient emulator, preserving its host data directory.
    if ($created) {
        & docker stop $containerName
        if ($LASTEXITCODE -eq 0) { & docker rm $containerName }
    }
    Pop-Location
}
