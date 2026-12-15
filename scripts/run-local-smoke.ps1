[CmdletBinding()]
param(
    [ValidateSet('submit','resume','status','cancel','inspect')]
    [string]$Action = 'submit',
    [string]$Config = 'configs/local/step12-smoke.json',
    [ValidateSet('generation','spectral','model','selection','dp','controller','reducer')]
    [string]$InjectFailureBefore
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$python = Join-Path $projectRoot '.venv/Scripts/python.exe'
$env:PYTHONPATH = Join-Path $projectRoot 'python'
$arguments = @('-m','adaptive_rho.local_platform',$Action,(Join-Path $projectRoot $Config))
if ($InjectFailureBefore -and $Action -in @('submit','resume')) { $arguments += @('--inject-failure-before',$InjectFailureBefore) }
& $python @arguments
if ($LASTEXITCODE -ne 0) { throw "Local platform $Action failed." }
