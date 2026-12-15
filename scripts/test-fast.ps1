[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$solution = Join-Path $projectRoot 'AdaptiveRhoPlatform.sln'
$python = Join-Path $projectRoot '.venv\Scripts\python.exe'

& dotnet restore $solution --locked-mode
if ($LASTEXITCODE -ne 0) { throw 'dotnet restore failed' }

& dotnet build $solution --configuration Release --no-restore
if ($LASTEXITCODE -ne 0) { throw 'dotnet build failed' }

& dotnet test $solution --configuration Release --no-build --no-restore --filter 'Category!=Slow'
if ($LASTEXITCODE -ne 0) { throw 'dotnet test failed' }

& $python -m compileall -q (Join-Path $projectRoot 'python\adaptive_rho')
if ($LASTEXITCODE -ne 0) { throw 'Python package compile check failed' }

$env:PYTHONPATH = Join-Path $projectRoot 'python'
& $python -m pytest -q (Join-Path $projectRoot 'python\tests')
if ($LASTEXITCODE -ne 0) { throw 'Python tests failed' }

Write-Output 'FAST_CHECKS_PASSED'
