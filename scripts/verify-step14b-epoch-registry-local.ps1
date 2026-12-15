[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
$run='epoch-registry-'+[Guid]::NewGuid().ToString('N')
$dataRoot=Join-Path $taskRoot "artifacts/step14b/$run"
$name='adaptive-rho-'+$run
$image='sha256:ff89bd48ff32cd8d9be5fee8873b65b8854dc408f1afe881be6eb00247bc0dab'
& docker image inspect $image --format '{{.Id}}'
if($LASTEXITCODE){throw 'Required pinned local image absent; no pull attempted'}
New-Item -ItemType Directory -Path $dataRoot | Out-Null
$created=$false
Push-Location (Join-Path $taskRoot 'infra')
try {
 & docker run -d --name $name --pull never --cpus 1 --memory 1g --pids-limit 256 --read-only --cap-drop ALL --security-opt no-new-privileges --publish '127.0.0.1::8000' --tmpfs '/tmp:rw,exec,nosuid,size=64m' --mount "type=bind,src=$dataRoot,dst=/data" $image '-Djava.library.path=./DynamoDBLocal_lib' -jar DynamoDBLocal.jar -sharedDb -dbPath /data
 if($LASTEXITCODE){throw 'Emulator failed'}
 $created=$true
 foreach($mode in @('create','resume','drain-resume','transition-resume','reservation-resume','scientific','result-resume','watchdog-resume')){
  if($mode -ne 'create'){& docker restart --timeout 5 $name;if($LASTEXITCODE){throw 'Restart failed'}}
  $binding=& docker port $name 8000
  if($LASTEXITCODE -or $binding -notmatch '^127\.0\.0\.1:[0-9]+$'){throw 'Non-loopback endpoint'}
  & node --import tsx scripts/verify-epoch-registry-local.ts ('http://'+$binding) $mode | Tee-Object -FilePath (Join-Path $dataRoot "$mode.log")
  if($LASTEXITCODE){throw "Epoch registry verification failed: $mode"}
 }
 Write-Output "EPOCH_REGISTRY_VERIFIED $dataRoot"
}finally{
 if($created){& docker stop --timeout 5 $name;if($LASTEXITCODE -eq 0){& docker rm $name}}
 Pop-Location
}
