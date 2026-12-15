[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('python','execution')][string]$Kind,[switch]$VerifyOnly)
$ErrorActionPreference='Stop'
$env:AWS_MAX_ATTEMPTS='1'
$root=Split-Path -Parent $PSScriptRoot
$approved=@{
 python=@{name='scientific-scratch-python-0707f55000844af09b5e1cceca673589';digest='sha256:2168c243298986afffec4f8901786822f927f5d6610416e8e78c9ca3014ee856';platform='sha256:02cbdddd2c3a0bc466cb8e6a6d364d2475e4ad8969b8a5d50b2352078c36ddfa';parent='sha256:bdfd35eb21664947cc0023968f45741b2df494b9facc283c26ec70fae0595b97'}
 execution=@{name='scientific-scratch-execution-d7728492b6fb454e809e79dc39deb0bc';digest='sha256:014038cd79a969e122642483177f02a2ae50eb1f14bb8787ccf4ee8a0acd837d';platform='sha256:e881efa7af9bfdb9eb50b11508c999f6c547d7aa68ff0136839bae5aca8e67a1';parent='sha256:e3a6a0a0867ecf0b79cf7d08843f4528f46cf6ad3c31b8126d537e9b87d02115'}
}[$Kind]
$build=Join-Path $root ('artifacts/step14b/'+$approved.name)
$digest=$approved.digest
$tag='step14b-'+$approved.name
$identity=aws sts get-caller-identity --profile adaptive-rho-deploy --output json | ConvertFrom-Json
if($LASTEXITCODE){throw 'STS failed'}
if($identity.Arn -notmatch ':assumed-role/AdaptiveRhoPlatformDeploymentRole/'){throw 'Wrong principal'}
$repo=aws ecr describe-repositories --repository-names adaptive-rho-dev-workers --region us-east-1 --profile adaptive-rho-deploy --output json | ConvertFrom-Json
if($LASTEXITCODE){throw 'Repository inspection failed'}
if($repo.repositories[0].imageTagMutability -ne 'IMMUTABLE'){throw 'Immutable repository required'}
$registry="$($identity.Account).dkr.ecr.us-east-1.amazonaws.com"
$target="$registry/adaptive-rho-dev-workers:$tag"
if(-not $VerifyOnly){
  $intent=Join-Path $build 'publication-intent.json'
  if(Test-Path -LiteralPath $intent){throw 'Publication attempted; reconcile with VerifyOnly, do not replay'}
  $proof=Get-Content (Join-Path $build 'local-verification.json') -Raw | ConvertFrom-Json
  if($proof.image -ne $digest -or $proof.baseIndexDigest -ne $approved.parent -or $proof.kind -ne $Kind -or
    $proof.scratch -ne 'PASS' -or $proof.appReadOnly -ne 'PASS' -or $proof.nonRoot -ne 'PASS' -or $proof.runtimeIdentity -ne 'PASS'){throw 'Verification proof mismatch'}
  if((Get-FileHash (Join-Path $build 'Dockerfile')).Hash.ToLowerInvariant() -ne $proof.dockerfileSha256 -or
    $proof.dockerfileSha256 -ne 'a4e6d30b017754abc4ac3d82bf69d9d47b9520373369e2ca8844c6ddd4c6b6a4'){throw 'Dockerfile changed'}
  if((Get-Content (Join-Path $build 'image-id.txt') -Raw).Trim() -ne $digest){throw 'Recorded image changed'}
  $image=docker image inspect $digest | ConvertFrom-Json
  if($LASTEXITCODE){throw 'Approved image absent'}
  if($image[0].Id -ne $digest -or $image[0].Architecture -ne 'amd64' -or $image[0].Os -ne 'linux' -or $image[0].Config.User -ne '65532:65532'){throw 'Image mismatch'}
  if((@($image[0].Config.Volumes.PSObject.Properties.Name) -join ',') -ne '/tmp'){throw 'Scratch volume missing'}
  $images=aws ecr list-images --repository-name adaptive-rho-dev-workers --region us-east-1 --profile adaptive-rho-deploy --output json | ConvertFrom-Json
  if($LASTEXITCODE){throw 'ListImages failed'}
  if($images.imageIds.imageTag -contains $tag){throw 'Tag already exists; no overwrite'}
  $config=Get-Content "$env:USERPROFILE/.docker/config.json" -Raw | ConvertFrom-Json
  if($config.credsStore -ne 'desktop'){throw 'Protected Docker credential store required'}
  $password=aws ecr get-login-password --region us-east-1 --profile adaptive-rho-deploy
  if($LASTEXITCODE){throw 'ECR authentication failed'}
  try { $password | docker login --username AWS --password-stdin $registry; if($LASTEXITCODE){throw 'Docker login failed'} }
  finally { $password=$null }
  & docker tag $digest $target
  if($LASTEXITCODE){throw 'Local publication tag failed'}
  $intentBytes=[Text.Encoding]::UTF8.GetBytes((@{tag=$tag; localIndexDigest=$digest; at=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json))
  $intentStream=[IO.File]::Open($intent,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try { $intentStream.Write($intentBytes,0,$intentBytes.Length); $intentStream.Flush($true) }
  finally { $intentStream.Dispose() }
  & docker push $target
  if($LASTEXITCODE){throw 'Push failed or uncertain; stop and reconcile, never blind retry'}
}
$remote=aws ecr describe-images --repository-name adaptive-rho-dev-workers --image-ids "imageTag=$tag" --region us-east-1 --profile adaptive-rho-deploy --output json | ConvertFrom-Json
if($LASTEXITCODE){throw 'Remote image inspection failed'}
if($remote.imageDetails.Count -ne 1 -or $remote.imageDetails[0].imageDigest -ne $digest){throw 'Published index digest mismatch'}
$index=aws ecr batch-get-image --repository-name adaptive-rho-dev-workers --image-ids "imageDigest=$digest" --region us-east-1 --profile adaptive-rho-deploy --output json | ConvertFrom-Json
if($LASTEXITCODE){throw 'Remote manifest inspection failed'}
if($index.failures.Count -or $index.images.Count -ne 1){throw 'Manifest unavailable'}
$manifest=$index.images[0].imageManifest | ConvertFrom-Json
$platform=@($manifest.manifests | Where-Object {$_.platform.os -eq 'linux' -and $_.platform.architecture -eq 'amd64'})
if($platform.Count -ne 1 -or $platform[0].digest -ne $approved.platform){throw 'Platform digest differs from tested build'}
$result=@{tag=$tag; indexDigest=$digest; linuxAmd64Digest=$platform[0].digest; verifiedAt=[DateTime]::UtcNow.ToString('o'); deployed=$false}
[IO.File]::WriteAllText((Join-Path $build 'publication-verification.json'),($result | ConvertTo-Json))
$result | ConvertTo-Json
