[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$infra = Join-Path $root 'infra'
$output = Join-Path $root 'artifacts\iac\step13'

Push-Location $infra
try {
    if (-not (Test-Path -LiteralPath 'node_modules')) { npm ci }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'TypeScript build failed.' }
    npm test
    if ($LASTEXITCODE -ne 0) { throw 'Infrastructure tests failed.' }
    npm audit --audit-level=high
    if ($LASTEXITCODE -ne 0) { throw 'Dependency audit failed.' }

    $env:CDK_DEFAULT_ACCOUNT = '000000000000'
    $env:CDK_DEFAULT_REGION = 'us-east-1'
    $env:AWS_REGION = 'us-east-1'
    foreach ($environment in @('dev', 'staging')) {
        $target = Join-Path $output $environment
        npx cdk synth --quiet -c "environment=$environment" --output $target
        if ($LASTEXITCODE -ne 0) { throw "CDK synth failed for $environment." }
    }
    $templates = Get-ChildItem -LiteralPath $output -Recurse -Filter '*.template.json' |
        Select-Object -ExpandProperty FullName
    npm run review -- @templates
    if ($LASTEXITCODE -ne 0) { throw 'Synthesized-template review failed.' }
}
finally {
    Pop-Location
}
