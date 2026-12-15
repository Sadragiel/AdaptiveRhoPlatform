[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
$run='epoch-container-'+[Guid]::NewGuid().ToString('N')
$dataRoot=Join-Path $taskRoot "artifacts/step14b/$run"
$dbName='adaptive-rho-'+$run
$dbImage='sha256:ff89bd48ff32cd8d9be5fee8873b65b8854dc408f1afe881be6eb00247bc0dab'
$workerImage='sha256:35f63534e2edab41e26a281d68a701d02407a85c60c5e76c5e57d12bd0bde674'
foreach($image in @($dbImage,$workerImage)){
 & docker image inspect $image --format '{{.Id}}'
 if($LASTEXITCODE){throw 'Required pinned local image absent; no pull attempted'}
}
New-Item -ItemType Directory -Path $dataRoot | Out-Null
$fixtures=Join-Path $dataRoot 'fixtures'
$output=Join-Path $dataRoot 'output'
New-Item -ItemType Directory -Path $output | Out-Null
foreach($relative in @('artifacts/generated/step06-smoke/contexts/000000.json',
 'artifacts/selections/step09-smoke/context-000000/selected-configurations/multi_criteria.json',
 'schemas/examples/v14b/epoch-work-plan.example.json')){
 $destination=Join-Path $fixtures $relative
 New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
 Copy-Item -LiteralPath (Join-Path $taskRoot $relative) -Destination $destination
}
$bundle=Join-Path $dataRoot 'verify.cjs'
$created=$false
Push-Location (Join-Path $taskRoot 'infra')
try {
 & ./node_modules/.bin/esbuild scripts/verify-epoch-container.ts --bundle --keep-names --platform=node --target=node22 --format=cjs "--outfile=$bundle"
 if($LASTEXITCODE){throw 'Harness bundle failed'}
 & docker run -d --name $dbName --pull never --network none --cpus 1 --memory 1g --pids-limit 256 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs '/tmp:rw,exec,nosuid,size=64m' $dbImage '-Djava.library.path=./DynamoDBLocal_lib' -jar DynamoDBLocal.jar -sharedDb -inMemory
 if($LASTEXITCODE){throw 'Local DB start failed'}
 $created=$true
 & docker run --rm --pull never --network "container:$dbName" --cpus 1 --memory 1g --pids-limit 256 --read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs '/tmp:rw,exec,nosuid,size=128m' --mount "type=bind,src=$fixtures,dst=/fixtures,readonly" --mount "type=bind,src=$bundle,dst=/verify.cjs,readonly" --mount "type=bind,src=$output,dst=/output" --entrypoint node $workerImage /verify.cjs | Tee-Object -FilePath (Join-Path $dataRoot 'run.log')
 if($LASTEXITCODE){throw 'Container scientific verification failed'}
 Write-Output "EPOCH_CONTAINER_VERIFIED $dataRoot"
}finally{
 if($created){& docker stop --timeout 5 $dbName;if($LASTEXITCODE -eq 0){& docker rm $dbName}}
 Pop-Location
}
