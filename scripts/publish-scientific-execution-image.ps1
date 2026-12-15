[CmdletBinding()]
param([switch]$VerifyOnly)
$ErrorActionPreference='Stop'
$env:AWS_MAX_ATTEMPTS='1'
$root=Split-Path -Parent $PSScriptRoot
$build=Join-Path $root 'artifacts/step14b/scientific-execution-272977cb9af04880ada8943121c352ca'
$digest='sha256:e3a6a0a0867ecf0b79cf7d08843f4528f46cf6ad3c31b8126d537e9b87d02115'
$tag='step14b-scientific-execution-272977cb9af04880ada8943121c352ca'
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
  $inventory=Get-Content (Join-Path $build 'build-inventory.json') -Raw | ConvertFrom-Json
  foreach($file in $inventory){
    $path=[IO.Path]::GetFullPath((Join-Path $build $file.path))
    if(-not $path.StartsWith($build+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Inventory escaped build'}
    if((Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() -ne $file.sha256){throw 'Build inventory changed'}
  }
  $image=docker image inspect $digest | ConvertFrom-Json
  if($LASTEXITCODE){throw 'Approved image absent'}
  if($image[0].Id -ne $digest -or $image[0].Architecture -ne 'amd64' -or $image[0].Os -ne 'linux' -or $image[0].Config.User -ne '65532:65532'){throw 'Image mismatch'}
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
if($platform.Count -ne 1 -or $platform[0].digest -ne 'sha256:8d8bab37ccc4ff5ab5deaa6b7f64fb755df02824119f4bd1abfdfdc325380f2c'){throw 'Platform digest differs from tested build'}
$result=@{tag=$tag; indexDigest=$digest; linuxAmd64Digest=$platform[0].digest; verifiedAt=[DateTime]::UtcNow.ToString('o'); deployed=$false}
[IO.File]::WriteAllText((Join-Path $build 'publication-verification.json'),($result | ConvertTo-Json))
$result | ConvertTo-Json
