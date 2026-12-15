[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location $projectRoot
try {
    docker build --provenance=false --file containers/Dockerfile.dotnet --tag adaptive-rho-dotnet:step12 .
    if ($LASTEXITCODE -ne 0) { throw 'dotnet image build failed' }
    foreach ($tag in 'adaptive-rho-control:step12','adaptive-rho-worker:step12','adaptive-rho-generator:step12') { docker tag adaptive-rho-dotnet:step12 $tag }
    docker build --provenance=false --file containers/Dockerfile.python --tag adaptive-rho-python:step12 .
    if ($LASTEXITCODE -ne 0) { throw 'python image build failed' }
    foreach ($tag in 'adaptive-rho-spectral:step12','adaptive-rho-model:step12','adaptive-rho-reducer:step12') { docker tag adaptive-rho-python:step12 $tag }
    $names = 'adaptive-rho-control:step12','adaptive-rho-worker:step12','adaptive-rho-generator:step12','adaptive-rho-spectral:step12','adaptive-rho-model:step12','adaptive-rho-reducer:step12'
    $images = foreach ($name in $names) {
        $id = docker image inspect --format '{{.Id}}' $name
        [ordered]@{ name=$name; digest=$id; source=if ($name -match 'control|worker|generator') {'containers/Dockerfile.dotnet'} else {'containers/Dockerfile.python'} }
    }
    $document = [ordered]@{ schema_version='1.0.0'; execution_mode='host-with-verified-images'; images=$images }
    $output = Join-Path $projectRoot 'artifacts/local/images.json'
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $output) | Out-Null
    $document | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $output -Encoding utf8NoBOM
    Get-Content -LiteralPath $output
}
finally { Pop-Location }
