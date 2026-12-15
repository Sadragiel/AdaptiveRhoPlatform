[CmdletBinding()]
param([switch]$VerifyOnly)
$ErrorActionPreference='Stop'
$env:AWS_MAX_ATTEMPTS='1'
$root=Split-Path -Parent $PSScriptRoot
$build=Join-Path $root 'artifacts/step14b/validator-cloud-162baf2d140d4d56a23e81f2448f6523'
$digest='sha256:9bd83aa0ba2eecd657190902fff7d148ac16605c7282c0cf9788d8300adcdd3c'
$tag='step14b-scientific-validator-162baf2d140d4d56a23e81f2448f6523'
function Save-NewJson($path,$value) {
  $stream=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
  try { $bytes=[Text.Encoding]::UTF8.GetBytes(($value | ConvertTo-Json -Depth 8)); $stream.Write($bytes); $stream.Flush($true) }
  finally { $stream.Dispose() }
}
$identity=aws sts get-caller-identity --profile adaptive-rho-deploy --region us-east-1 --output json | ConvertFrom-Json
if($LASTEXITCODE){throw 'STS failed'}
if($identity.Arn -notmatch ':assumed-role/AdaptiveRhoPlatformDeploymentRole/'){throw 'Wrong principal'}
$registry="$($identity.Account).dkr.ecr.us-east-1.amazonaws.com"
$target="$registry/adaptive-rho-dev-workers:$tag"
if(-not $VerifyOnly){
  $intent=Join-Path $build 'publication-intent.json'
  if(Test-Path -LiteralPath $intent){throw 'Intent exists: reconcile with VerifyOnly, never replay'}
  if((Get-FileHash -LiteralPath (Join-Path $build 'package/validator-scope.json')).Hash.ToLowerInvariant() -ne '90b460fdc9d661765125b7776fd3270bb532b1e809f4825ea774d8336ee843c9'){throw 'Scope changed'}
  $image=docker image inspect $digest | ConvertFrom-Json
  if($LASTEXITCODE){throw 'Image inspection failed'}
  if($image[0].Id -ne $digest -or $image[0].Architecture -ne 'amd64' -or $image[0].Os -ne 'linux' -or $image[0].Config.User -ne '65532:65532'){throw 'Image mismatch'}
  $repo=aws ecr describe-repositories --repository-names adaptive-rho-dev-workers --region us-east-1 --profile adaptive-rho-deploy --output json | ConvertFrom-Json
  if($LASTEXITCODE){throw 'Repository read failed'}
  if($repo.repositories[0].imageTagMutability -ne 'IMMUTABLE'){throw 'Immutable repository required'}
  $images=aws ecr list-images --repository-name adaptive-rho-dev-workers --region us-east-1 --profile adaptive-rho-deploy --output json | ConvertFrom-Json
  if($LASTEXITCODE){throw 'Tag inventory failed'}
  if($images.imageIds.imageTag -contains $tag){throw 'Tag exists; verify without push'}
  $dockerConfig=Get-Content -LiteralPath "$env:USERPROFILE/.docker/config.json" -Raw | ConvertFrom-Json
  if($dockerConfig.credsStore -ne 'desktop'){throw 'Protected credential store required'}
  $password=aws ecr get-login-password --region us-east-1 --profile adaptive-rho-deploy
  if($LASTEXITCODE){throw 'ECR authentication failed'}
  try { $password | docker login --username AWS --password-stdin $registry; if($LASTEXITCODE){throw 'Docker login failed'} }
  finally { $password=$null }
  docker tag $digest $target
  if($LASTEXITCODE){throw 'Local tag failed'}
  Save-NewJson $intent @{tag=$tag;manifestDigest=$digest;at=[DateTime]::UtcNow.ToString('o')}
  docker push $target
  if($LASTEXITCODE){throw 'Push failed or uncertain: stop; never retry blindly'}
}
$remote=aws ecr describe-images --repository-name adaptive-rho-dev-workers --image-ids "imageTag=$tag" --region us-east-1 --profile adaptive-rho-deploy --output json | ConvertFrom-Json
if($LASTEXITCODE){throw 'Remote digest read failed'}
if($remote.imageDetails.Count -ne 1 -or $remote.imageDetails[0].imageDigest -ne $digest){throw 'Remote digest mismatch'}
$response=aws ecr batch-get-image --repository-name adaptive-rho-dev-workers --image-ids "imageDigest=$digest" --region us-east-1 --profile adaptive-rho-deploy --output json | ConvertFrom-Json
if($LASTEXITCODE){throw 'Manifest read failed'}
if($response.failures.Count -or $response.images.Count -ne 1){throw 'Manifest unavailable'}
$raw=$response.images[0].imageManifest
$hash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($raw))).ToLowerInvariant()
if("sha256:$hash" -ne $digest){throw 'Manifest content hash mismatch'}
$manifest=$raw | ConvertFrom-Json
if($manifest.config.digest -ne 'sha256:2b11172b3d44c351e01623fe153cde48e54bd782c96545d2763f23abec9306f5'){throw 'Image config mismatch'}
$report=@{tag=$tag;manifestDigest=$digest;configDigest=$manifest.config.digest;verifiedAt=[DateTime]::UtcNow.ToString('o');published=$true;deployed=$false}
Save-NewJson (Join-Path $build 'publication-verification.json') $report
$report | ConvertTo-Json
