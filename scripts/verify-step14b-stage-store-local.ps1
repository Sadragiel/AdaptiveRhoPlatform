[CmdletBinding()]
param([ValidatePattern('^[a-f0-9]{32}$')][string]$ScientificRunId, [switch]$RealTraining)
$ErrorActionPreference='Stop'
if($RealTraining -and -not $ScientificRunId){throw 'RealTraining requires a scientific fixture'}
$taskRoot=Split-Path -Parent $PSScriptRoot
$run='stage-store-'+[Guid]::NewGuid().ToString('N')
$dataRoot=Join-Path $taskRoot "artifacts/step14b/$run"
$name='adaptive-rho-'+$run
$image='sha256:ff89bd48ff32cd8d9be5fee8873b65b8854dc408f1afe881be6eb00247bc0dab'
& docker image inspect $image --format '{{.Id}}'
if($LASTEXITCODE){throw 'Pinned local image absent; no pull attempted'}
New-Item -ItemType Directory -Path $dataRoot | Out-Null
$created=$false
Push-Location (Join-Path $taskRoot 'infra')
try {
 & docker run -d --name $name --pull never --cpus 1 --memory 1g --pids-limit 256 --read-only --cap-drop ALL --security-opt no-new-privileges --publish '127.0.0.1::8000' --tmpfs '/tmp:rw,exec,nosuid,size=64m' --mount "type=bind,src=$dataRoot,dst=/data" $image '-Djava.library.path=./DynamoDBLocal_lib' -jar DynamoDBLocal.jar -sharedDb -dbPath /data
 if($LASTEXITCODE){throw 'Emulator failed'}
 $created=$true
 foreach($mode in @('create','resume')){
  if($mode -ne 'create'){& docker restart --timeout 5 $name;if($LASTEXITCODE){throw 'Restart failed'}}
  $binding=& docker port $name 8000
  if($LASTEXITCODE -or $binding -notmatch '^127\.0\.0\.1:[0-9]+$'){throw 'Non-loopback endpoint'}
  if($ScientificRunId){
   $extra=@();if($RealTraining){$extra=@('real-training',$dataRoot)}
   & node --import tsx scripts/verify-scientific-stage-artifacts-local.ts ('http://'+$binding) $mode $ScientificRunId @extra | Tee-Object -FilePath (Join-Path $dataRoot "$mode.log")
  }else{
   & node --import tsx scripts/verify-scientific-stage-store-local.ts ('http://'+$binding) $mode | Tee-Object -FilePath (Join-Path $dataRoot "$mode.log")
  }
  if($LASTEXITCODE){throw "Stage-store verification failed: $mode"}
 }
 Write-Output "STAGE_STORE_VERIFIED $dataRoot"
}finally{
 if($created){& docker stop --timeout 5 $name;if($LASTEXITCODE -eq 0){& docker rm $name}}
 Pop-Location
}
