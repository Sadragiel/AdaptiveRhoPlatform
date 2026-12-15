[CmdletBinding()]
param([string]$Config = 'configs/local/step12-smoke.json')

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$projectRoot = Split-Path -Parent $PSScriptRoot
$configuration = Get-Content -LiteralPath (Join-Path $projectRoot $Config) -Raw | ConvertFrom-Json
$experimentRoot = Join-Path $projectRoot $configuration.output_root
$bundle = Join-Path $experimentRoot 'bundle'
$state = Get-Content -LiteralPath (Join-Path $experimentRoot 'metadata/state.json') -Raw | ConvertFrom-Json
$manifestPath = Join-Path $bundle 'manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$result = Get-Content -LiteralPath (Join-Path $bundle 'result-row.json') -Raw | ConvertFrom-Json

if ($state.status -ne 'complete' -or -not $manifest.complete -or -not $result.verified) {
    throw 'Experiment, bundle, or mathematical result is not complete and verified.'
}
foreach ($entry in $manifest.files) {
    $path = Join-Path $bundle $entry.path
    $actual = 'sha256:' + (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
    if ($actual -ne $entry.sha256 -or (Get-Item -LiteralPath $path).Length -ne $entry.bytes) {
        throw "Bundle entry mismatch: $($entry.path)"
    }
}
$bundleHash = 'sha256:' + (Get-FileHash -Algorithm SHA256 -LiteralPath $manifestPath).Hash.ToLowerInvariant()
if ($bundleHash -ne $state.bundle_manifest_hash) { throw 'State/bundle hash mismatch.' }
$companion = (Get-Content -LiteralPath (Join-Path $bundle 'manifest.sha256') -Raw).Split()[0]
if ($companion -ne $bundleHash) { throw 'Bundle companion hash mismatch.' }
$objectRoot = Join-Path $experimentRoot ('object-store/' + $bundleHash.Substring(7))
foreach ($name in 'result-row.json','dependencies.json','manifest.json','manifest.sha256') {
    $source = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $bundle $name)
    $copy = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $objectRoot $name)
    if ($source.Hash -ne $copy.Hash) { throw "Object-store copy mismatch: $name" }
}
foreach ($image in $result.container_images.images) {
    $actual = docker image inspect --format '{{.Id}}' $image.name
    if ($LASTEXITCODE -ne 0 -or $actual -ne $image.digest) { throw "Image digest mismatch: $($image.name)" }
}
if (-not $result.code_sha256 -or -not $result.platform_config_sha256 -or
    @($result.runtime_config_sha256.psobject.Properties).Count -lt 5) {
    throw 'Code or configuration provenance is incomplete.'
}

Write-Output "STEP12_BUNDLE_SHA256=$bundleHash"
Write-Output "STEP12_CODE_SHA256=$($result.code_sha256)"
Write-Output "STEP12_OUTPUT_BYTES=$((Get-ChildItem -LiteralPath $experimentRoot -File -Recurse | Measure-Object Length -Sum).Sum)"
Write-Output 'STEP12_VERIFICATION_PASSED'
