param(
  [Parameter(Mandatory)][string]$Repository,
  [Parameter(Mandatory)][string]$OutputDirectory,
  [ValidateSet('Contracts','FullDeadline')][string]$Check='Contracts'
)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$pool="$root/protocol/medium-inputs"
$model=Join-Path $Repository 'artifacts/research-to-report/20261207-chapter4-local-v1/chapter4-model-main/accepted-model.onnx'
$conditions=Get-Content -Raw -LiteralPath "$pool/manifest.json"|ConvertFrom-Json
$image='sha256:7fef617b932d9431b9a3f11e6da78e2932d1d951737d7239118e0f5cf00fe38b'
$inspection=@(& docker image inspect $image|ConvertFrom-Json -AsHashtable)
if($LASTEXITCODE -ne 0 -or $inspection.Count -ne 1 -or $inspection[0].Architecture -cne 'amd64' -or
   $inspection[0].Os -cne 'linux' -or !($inspection[0].RepoDigests|Where-Object {$_ -clike "*@$image"})){
  throw 'Exact local qualified image required'
}
New-Item -ItemType Directory -Force -Path $OutputDirectory|Out-Null
function Replay([int]$condition,[string]$name,[string[]]$parameters){
  $case=$conditions.conditions[$condition]
  $source=Join-Path $pool $case.file
  if(('sha256:'+(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()) -cne $case.sha256){
    throw 'Frozen input differs'
  }
  $out=Join-Path $OutputDirectory "$name.json"
  if(Test-Path -LiteralPath $out){
    $existing=Get-Content -Raw -LiteralPath $out|ConvertFrom-Json -AsHashtable
    if($existing.input_sha256 -cne $case.sha256 -or $existing.seed -cne $case.pair_seeds[0]){
      throw 'Existing replay belongs to a different input'
    }
    "Existing capture verified for independent validation: $name"
    return
  }
  $argsList=@('run','--rm','--pull','never','--network','none','--read-only','--cpus','2','--memory','2g',
    '--cap-drop','ALL','--security-opt','no-new-privileges','--tmpfs','/tmp:rw,noexec,nosuid,mode=1777,size=64m',
    '--mount',"type=bind,source=$root/qualify_phase_lifecycle.py,target=/probe/run.py,readonly",
    '--mount',"type=bind,source=$root/fixed_work_shard.py,target=/probe/fixed_work_shard.py,readonly",
    '--mount',"type=bind,source=$root/medium_package_probe.py,target=/probe/medium_package_probe.py,readonly",
    '--mount',"type=bind,source=$source,target=/probe/input.json,readonly",
    '--mount',"type=bind,source=$model,target=/probe/model.onnx,readonly",
    '-e','PYTHONPATH=/probe:/app/calibration:/app/python','-e','PYTHONDONTWRITEBYTECODE=1','-e','HOME=/tmp',
    '--entrypoint','/usr/local/bin/python',$image,'/probe/run.py','/probe/input.json','/probe/model.onnx',$case.pair_seeds[0])
  $data=& docker @argsList @parameters
  if($LASTEXITCODE -ne 0){throw "Isolated controller failed: $name"}
  $proof=$data|ConvertFrom-Json -AsHashtable
  if($proof.input_sha256 -cne $case.sha256){throw 'Replay output binding differs'}
  $body=($data -join "`n")+"`n"
  $file=[IO.File]::Open($out,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
  try{$bytes=[Text.Encoding]::UTF8.GetBytes($body);$file.Write($bytes,0,$bytes.Length);$file.Flush($true)}finally{$file.Dispose()}
  $proof.trials|ForEach-Object {@{check=$name;mode=$_.method;tally=$_.tally}}|ConvertTo-Json -Depth 5 -Compress
}
if($Check -eq 'FullDeadline'){
  Replay 2 'condition-2-full-600' @('--seconds','600','--maximum-transitions','0','--mode','full')
}else{
  Replay 0 'condition-0' @()
  Replay 1 'condition-1' @()
  Replay 2 'condition-2' @()
  Replay 2 'condition-2-deadline' @('--seconds','1')
}
