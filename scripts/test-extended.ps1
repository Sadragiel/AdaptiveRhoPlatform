$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$projectRoot = Split-Path -Parent $PSScriptRoot
$mount = "type=bind,source=$projectRoot,target=/workspace"
$fixtures = @(
    @{
        Name = 'STEP02'
        Generator = 'scripts/sage/generate_step02_fixtures.sage'
        Accepted = 'tests/fixtures/step02/sage-field-weierstrass-v1.json'
        Temporary = 'tests/fixtures/step02/.sage-field-weierstrass-v1.generated.json'
    },
    @{
        Name = 'STEP03'
        Generator = 'scripts/sage/generate_step03_fixtures.sage'
        Accepted = 'tests/fixtures/step03/sage-curve-conversions-v1.json'
        Temporary = 'tests/fixtures/step03/.sage-curve-conversions-v1.generated.json'
    },
    @{
        Name = 'STEP05'
        Generator = 'scripts/sage/generate_step05_fixtures.sage'
        Accepted = 'tests/fixtures/step05/sage-r-adding-context-v1.json'
        Temporary = 'tests/fixtures/step05/.sage-r-adding-context-v1.generated.json'
    }
)

try {
    & (Join-Path $PSScriptRoot 'test-fast.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Fast checks failed.' }

    $benchmarkProject = Join-Path $projectRoot 'benchmarks/AdaptiveRho.Benchmarks/AdaptiveRho.Benchmarks.csproj'
    dotnet restore $benchmarkProject --locked-mode
    if ($LASTEXITCODE -ne 0) { throw 'Locked benchmark restore failed.' }
    dotnet build $benchmarkProject --configuration Release --no-restore
    if ($LASTEXITCODE -ne 0) { throw 'Benchmark harness build failed.' }

    docker info --format '{{.ServerVersion}}' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Docker Engine is unavailable.' }

    foreach ($fixture in $fixtures) {
        docker run --rm --mount $mount sagemath/sagemath:10.9 `
            sage "/workspace/$($fixture.Generator)" "/workspace/$($fixture.Temporary)"
        if ($LASTEXITCODE -ne 0) { throw "$($fixture.Name) SageMath fixture generation failed." }

        $fixturePath = Join-Path $projectRoot $fixture.Accepted
        $temporaryPath = Join-Path $projectRoot $fixture.Temporary
        $acceptedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $fixturePath).Hash
        $generatedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $temporaryPath).Hash
        if ($acceptedHash -ne $generatedHash) {
            throw "$($fixture.Name) SageMath fixture is not reproducible. Accepted=$acceptedHash Generated=$generatedHash"
        }

        Write-Output "$($fixture.Name)_SAGEMATH_FIXTURE_SHA256=$acceptedHash"
    }

    $generationConfig = Join-Path $projectRoot 'configs/generation/step06-smoke.json'
    dotnet run --project (Join-Path $projectRoot 'src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj') `
        --configuration Release --no-build -- generate-candidates $generationConfig
    if ($LASTEXITCODE -ne 0) { throw 'STEP06 candidate generation failed.' }

    $env:PYTHONPATH = Join-Path $projectRoot 'python'
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.schemas.validate_step06 `
        (Join-Path $projectRoot 'artifacts/generated/step06-smoke') `
        --schemas (Join-Path $projectRoot 'schemas/v1')
    if ($LASTEXITCODE -ne 0) { throw 'STEP06 Python schema validation failed.' }

    docker run --rm --mount $mount sagemath/sagemath:10.9 `
        sage '/workspace/scripts/sage/validate_step06_artifacts.sage' '/workspace/artifacts/generated/step06-smoke'
    if ($LASTEXITCODE -ne 0) { throw 'STEP06 SageMath artifact validation failed.' }
    $step06Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath `
        (Join-Path $projectRoot 'artifacts/generated/step06-smoke/manifest.json')).Hash
    Write-Output "STEP06_MANIFEST_SHA256=$step06Hash"

    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.spectral.pipeline `
        (Join-Path $projectRoot 'configs/spectral/step07-smoke.json')
    if ($LASTEXITCODE -ne 0) { throw 'STEP07 spectral evaluation failed.' }
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.schemas.validate_step07 `
        (Join-Path $projectRoot 'artifacts/labeled/step07-smoke') `
        --candidate-root (Join-Path $projectRoot 'artifacts/generated/step06-smoke') `
        --schemas (Join-Path $projectRoot 'schemas/v1')
    if ($LASTEXITCODE -ne 0) { throw 'STEP07 label validation failed.' }
    $step07Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath `
        (Join-Path $projectRoot 'artifacts/labeled/step07-smoke/manifest.json')).Hash
    Write-Output "STEP07_MANIFEST_SHA256=$step07Hash"

    dotnet run --project (Join-Path $projectRoot 'src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj') `
        --configuration Release --no-build -- generate-candidates `
        (Join-Path $projectRoot 'configs/generation/step06-calibration.json')
    if ($LASTEXITCODE -ne 0) { throw 'STEP08 calibration candidate generation failed.' }
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.spectral.pipeline `
        (Join-Path $projectRoot 'configs/spectral/step07-calibration.json')
    if ($LASTEXITCODE -ne 0) { throw 'STEP08 calibration labeling failed.' }
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.neural.train `
        (Join-Path $projectRoot 'configs/neural/step08-calibration.json')
    if ($LASTEXITCODE -ne 0) { throw 'STEP08 neural training/export failed.' }
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.neural.validate `
        (Join-Path $projectRoot 'artifacts/models/step08-calibration')
    if ($LASTEXITCODE -ne 0) { throw 'STEP08 model artifact validation failed.' }
    $step08Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath `
        (Join-Path $projectRoot 'artifacts/models/step08-calibration/manifest.json')).Hash
    Write-Output "STEP08_MANIFEST_SHA256=$step08Hash"

    $selectorConfig = Join-Path $projectRoot 'configs/selection/step09-smoke.json'
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.selection.selector $selectorConfig
    if ($LASTEXITCODE -ne 0) { throw 'STEP09 hierarchical selection failed.' }
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.selection.validate $selectorConfig
    if ($LASTEXITCODE -ne 0) { throw 'STEP09 selection validation failed.' }
    $noExactConfig = Join-Path $projectRoot 'configs/selection/step09-no-exact-smoke.json'
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.selection.selector $noExactConfig
    if ($LASTEXITCODE -ne 0) { throw 'STEP09 no-exact selection failed.' }
    & (Join-Path $projectRoot '.venv/Scripts/python.exe') -m adaptive_rho.selection.validate $noExactConfig
    if ($LASTEXITCODE -ne 0) { throw 'STEP09 no-exact selection validation failed.' }
    $step09Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath `
        (Join-Path $projectRoot 'artifacts/selections/step09-smoke/manifest.json')).Hash
    Write-Output "STEP09_MANIFEST_SHA256=$step09Hash"

    dotnet run --project (Join-Path $projectRoot 'src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj') `
        --configuration Release --no-build -- run-dp-experiment `
        (Join-Path $projectRoot 'configs/parallel/step10-smoke.json')
    if ($LASTEXITCODE -ne 0) { throw 'STEP10 distinguished-point smoke experiment failed.' }
    $step10Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath `
        (Join-Path $projectRoot 'artifacts/parallel/step10-smoke/manifest.json')).Hash
    Write-Output "STEP10_MANIFEST_SHA256=$step10Hash"

    dotnet run --project (Join-Path $projectRoot 'src/AdaptiveRho.Cli/AdaptiveRho.Cli.csproj') `
        --configuration Release --no-build -- simulate-controller `
        (Join-Path $projectRoot 'configs/controller/step11-smoke.json')
    if ($LASTEXITCODE -ne 0) { throw 'STEP11 controller simulation failed.' }
    $step11Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath `
        (Join-Path $projectRoot 'artifacts/controller/step11-smoke/manifest.json')).Hash
    Write-Output "STEP11_MANIFEST_SHA256=$step11Hash"

    & (Join-Path $PSScriptRoot 'build-local-images.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'STEP12 image build failed.' }
    & (Join-Path $PSScriptRoot 'run-local-smoke.ps1') -Action resume
    if ($LASTEXITCODE -ne 0) { throw 'STEP12 local end-to-end pipeline failed.' }
    & (Join-Path $PSScriptRoot 'verify-step12.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'STEP12 artifact verification failed.' }
    Write-Output 'EXTENDED_CHECKS_PASSED'
}
finally {
    foreach ($fixture in $fixtures) {
        Remove-Item -LiteralPath (Join-Path $projectRoot $fixture.Temporary) `
            -Force -ErrorAction SilentlyContinue
    }
}
