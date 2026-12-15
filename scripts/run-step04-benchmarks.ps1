param(
    [string]$Filter = '*'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$projectRoot = Split-Path -Parent $PSScriptRoot
$project = Join-Path $projectRoot 'benchmarks/AdaptiveRho.Benchmarks/AdaptiveRho.Benchmarks.csproj'
$timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$runDirectory = Join-Path $projectRoot "artifacts/benchmarks/step04/$timestamp"
$rawDirectory = Join-Path $runDirectory 'raw'
New-Item -ItemType Directory -Force -Path $rawDirectory | Out-Null

$processor = Get-CimInstance Win32_Processor | Select-Object -First 1
$operatingSystem = Get-CimInstance Win32_OperatingSystem
$battery = Get-CimInstance Win32_Battery
$powerScheme = (powercfg /getactivescheme) -join ''
$environment = [ordered]@{
    schema_version = '1.0.0'
    captured_at_utc = (Get-Date).ToUniversalTime().ToString('o')
    machine = $env:COMPUTERNAME
    os = $operatingSystem.Caption
    os_version = $operatingSystem.Version
    processor = $processor.Name
    physical_cores = $processor.NumberOfCores
    logical_processors = $processor.NumberOfLogicalProcessors
    max_clock_mhz = $processor.MaxClockSpeed
    power_scheme = $powerScheme.Trim()
    battery_present = $null -ne $battery
    dotnet_sdk = (dotnet --version).Trim()
    git_revision = (git -C (Split-Path -Parent $projectRoot) rev-parse HEAD).Trim()
    git_branch = (git -C (Split-Path -Parent $projectRoot) branch --show-current).Trim()
    benchmarkdotnet = '0.15.8'
    filter = $Filter
}
$environment | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $runDirectory 'environment.json') -Encoding utf8

dotnet restore $project --locked-mode
if ($LASTEXITCODE -ne 0) { throw 'Benchmark project restore failed.' }
dotnet run --project $project --configuration Release --no-restore -- `
    --artifacts $rawDirectory --filter $Filter --join
if ($LASTEXITCODE -ne 0) { throw 'BenchmarkDotNet run failed.' }

$files = Get-ChildItem -LiteralPath $runDirectory -Recurse -File
$manifest = [ordered]@{
    schema_version = '1.0.0'
    run_id = $timestamp
    files = @($files | ForEach-Object {
        [ordered]@{
            # Windows PowerShell 5.1 runs on .NET Framework, which does not expose
            # Path.GetRelativePath. Uri.MakeRelativeUri keeps the runner compatible
            # with both Windows PowerShell 5.1 and PowerShell 7+.
            path = ([Uri]((Resolve-Path -LiteralPath $runDirectory).Path.TrimEnd('\') + '\')).MakeRelativeUri([Uri]$_.FullName).ToString()
            bytes = $_.Length
            sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
        }
    })
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $runDirectory 'manifest.json') -Encoding utf8
Write-Output "STEP04_BENCHMARK_RUN=$runDirectory"
