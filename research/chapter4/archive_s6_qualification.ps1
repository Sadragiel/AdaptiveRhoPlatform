param([Parameter(Mandatory)][string]$Release)
$ErrorActionPreference='Stop'
$env:AWS_MAX_ATTEMPTS='1'
$env:AWS_IGNORE_CONFIGURED_ENDPOINT_URLS='true'
$option=@('--profile','adaptive-rho-deploy','--region','us-east-1','--no-cli-pager','--output','json')
function Read-Json([string]$path){Get-Content -LiteralPath $path -Raw | ConvertFrom-Json -AsHashtable}
function Sha([string]$path){'sha256:'+(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()}
function Copy-Exact([string]$source,[string]$destination){
  if(!(Test-Path -LiteralPath $destination)){Copy-Item -LiteralPath $source -Destination $destination}
  if((Sha $source) -cne (Sha $destination)){throw "Archived bytes differ: $destination"}
}
$plan=Read-Json (Join-Path $Release 'release-plan.json')
$account=$plan.account
if($account -notmatch '^[0-9]{12}$' -or $plan.runs.Count -ne 4){throw 'Expected four exact qualification runs'}
$identity=& aws sts get-caller-identity --query Account @option|ConvertFrom-Json
if($LASTEXITCODE -ne 0 -or $identity -cne $account){throw 'AWS account differs'}
$bucket="adaptive-rho-dev-artifacts-$account-us-east-1"
$folder=Join-Path $PSScriptRoot 'technical/s6-small-aws-raw'
New-Item -ItemType Directory -Force -Path $folder|Out-Null
$inventory=foreach($run in $plan.runs){
  $id=$run.experimentId
  if($id -notmatch '^v2-medium-b-[0-9]{14}-bits(36|40)-workers-[12]$'){throw 'Unqualified run ID'}
  $local=Join-Path $Release "live/runs/$id"
  $term=Read-Json (Join-Path $local 'terminal.json')
  $result=$term.value
  if($result.status -cne 'SUCCEEDED' -or $result.executionArn -cnotlike "*:$id" -or
     $result.report.merged_work_sha256 -cne $run.workSha256 -or $result.report.partitions.Count -ne $run.concurrentWorkers){
     throw 'Expected exact successful terminal receipt'
  }
  $target=Join-Path $folder $id
  New-Item -ItemType Directory -Force -Path $target|Out-Null
  foreach($name in 'input-ack','admission-ack','start-ack','terminal'){
    Copy-Exact (Join-Path $local "$name.json") (Join-Path $target "$name.json")
  }
  Copy-Exact (Join-Path $Release ("qualification/"+$run.inputFile)) (Join-Path $target 'frozen-input.json')
  if((Sha (Join-Path $target 'frozen-input.json')) -cne $run.inputSha256){throw 'Input digest mismatch'}
  $ref=$result.artifact
  $summary=Join-Path $target 'coordinator-result.json'
  if(!(Test-Path -LiteralPath $summary)){
    $metadata=& aws s3api get-object --bucket $bucket --key $ref.key --version-id $ref.versionId --expected-bucket-owner $account $summary @option|ConvertFrom-Json -AsHashtable
    if($LASTEXITCODE -ne 0 -or $metadata.VersionId -cne $ref.versionId){throw 'Exact coordinator VersionId readback failed'}
  }
  if((Get-Item -LiteralPath $summary).Length -ne $ref.bytes -or (Sha $summary) -cne $ref.sha256){throw 'Coordinator artifact bytes differ'}
  $shards=foreach($partition in $result.report.partitions){
    $name=$partition.sha256.Replace(':','-')+'.json'
    $path=Join-Path $target $name
    Copy-Exact (Join-Path $local $name) $path
    if((Get-Item -LiteralPath $path).Length -ne $partition.bytes -or (Sha $path) -cne $partition.sha256){throw 'Partition bytes differ'}
    @{file=$name;source=$partition}
  }
  @{experimentId=$id;source=$result.executionArn;coordinator=@{file='coordinator-result.json';source=$ref};
    partitions=@($shards);terminalSha256=(Sha (Join-Path $target 'terminal.json'));frozenInput=$run.inputSha256}
}
$health=& aws dynamodb get-item --table-name adaptive-rho-dev-control-metadata --key 'pk={S=EXECUTION_GLOBAL},sk={S=CAPACITY}' --consistent-read --query 'Item.active.N' @option|ConvertFrom-Json
if($LASTEXITCODE -ne 0 -or $health -cne '0'){throw 'Global capacity not idle'}
$cluster=& aws ecs describe-clusters --clusters adaptive-rho-dev-execution --query 'clusters[0].{running:runningTasksCount,pending:pendingTasksCount}' @option|ConvertFrom-Json -AsHashtable
if($LASTEXITCODE -ne 0 -or !$cluster -or $cluster.running -ne 0 -or $cluster.pending -ne 0){throw 'ECS workload not idle'}
$alarm=& aws cloudwatch describe-alarms --alarm-names adaptive-rho-dev-execution-watchdog-errors --query 'MetricAlarms[0].StateValue' @option|ConvertFrom-Json
if($LASTEXITCODE -ne 0 -or $alarm -cne 'OK'){throw 'Watchdog alarm differs'}
$ledger=& aws dynamodb get-item --table-name adaptive-rho-dev-control-metadata --key 'pk={S=MONTH#2026-12},sk={S=EXECUTION_RESERVATIONS}' --consistent-read --query 'Item.{cap:cap_micro_usd.N,reserved:reserved_micro_usd.N}' @option|ConvertFrom-Json -AsHashtable
if($LASTEXITCODE -ne 0 -or $ledger.cap -ne $plan.ledger.cap -or $ledger.reserved -ne $plan.ledger.cap){throw 'Exact ledger closure differs'}
[IO.File]::WriteAllText((Join-Path $folder 'inventory.json'),(@{at=[DateTimeOffset]::UtcNow.ToString('o');scope='small paired qualification';
  state='VERIFIED';capacity=0;watchdog=$alarm;cluster=$cluster;ledger=$ledger;image=$plan.imageDigest;observations=@($inventory)}|ConvertTo-Json -Depth 30))
'PASS: six exact partitions, four coordinator results and receipts, idle ECS and exact ledger readback'
