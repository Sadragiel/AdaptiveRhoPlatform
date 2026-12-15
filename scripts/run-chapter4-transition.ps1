param([Parameter(Mandatory)][string]$ArtifactRoot)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Push-Location -LiteralPath $root
try {
    $data=(Resolve-Path -LiteralPath $ArtifactRoot).Path
    $artifactPrefix=(Resolve-Path -LiteralPath 'artifacts').Path + [IO.Path]::DirectorySeparatorChar
    if(!$data.StartsWith($artifactPrefix,[StringComparison]::OrdinalIgnoreCase)){throw 'Expected local research artifacts'}
    function Hash([string]$path){ (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() }

    $dataset=Get-Content -LiteralPath "$data/generation-5000/verified.json" -Raw | ConvertFrom-Json
    if(!$dataset.complete -or $dataset.contexts -ne 5000 -or $dataset.candidates -ne 480000 -or
        'sha256:'+(Hash "$data/dataset-main/manifest.json") -ne $dataset.manifest_sha256){
        throw 'The concurrent generation and independent verification must finish before timing'
    }
    $gate=Get-Content -LiteralPath "$data/transition-qualification.verified.json" -Raw | ConvertFrom-Json
    if($gate.status -ne 'PASS' -or $gate.negativeChecks -ne 8 -or !$gate.mainFixturesUnchanged -or
        (Hash $gate.manifest) -ne $gate.sha256){throw 'Exact transition qualification is required'}
    $qualified=Get-Content -LiteralPath $gate.manifest -Raw | ConvertFrom-Json -AsHashtable
    $bin='src/AdaptiveRho.Cli/bin/Release/net8.0'
    foreach($name in $qualified.code_sha256.Keys){
        if((Hash "$bin/$name.dll") -ne $qualified.code_sha256[$name]){throw "Mixed qualified binary $name"}
    }
    $script='scripts/chapter4_full_transition.py'
    if((Hash $script) -ne $qualified.exporter_sha256){throw 'Exporter changed after qualification'}

    $inputDir="$ArtifactRoot/transition-fixtures-v2-main"
    $timingDir="$ArtifactRoot/transition-main"
    $export="$ArtifactRoot/transition-main-export"
    $intent="$ArtifactRoot/transition-main.intent.json"
    $fixturesProof=Get-Content -LiteralPath "$data/transition-main-fixtures.verified.json" -Raw | ConvertFrom-Json -AsHashtable
    $bitsList=@(31,61,127,255)
    $fixtures=@(foreach($n in $bitsList){
        $path="$inputDir/fixtures-$n.json"
        $hash=Hash $path
        if($fixturesProof["$n"].contexts -ne 100 -or $fixturesProof["$n"].sha256 -ne $hash -or
            $hash -ne (Hash "$ArtifactRoot/transition-fixtures-v3-main-replay/fixtures-$n.json")){
            throw "Fixture $n changed since qualification"
        }
        [ordered]@{fieldBits=$n;path=$path;sha256=$hash}
    })
    if((Test-Path -LiteralPath $intent) -or (Test-Path -LiteralPath $timingDir) -or (Test-Path -LiteralPath $export)){
        throw 'Read back the existing main run before continuation'
    }
    $cpu=Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors
    $memory=(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
    [ordered]@{schema='chapter4-transition-main-intent.1';qualificationSha256=$gate.sha256;
        datasetSha256=$dataset.manifest_sha256;planSha256=(Hash 'plan/CHAPTER4_FULL_TRANSITION.md');
        fixtureFiles=$fixtures;codeSha256=$qualified.code_sha256;exporterSha256=$qualified.exporter_sha256;
        cpu=$cpu;physicalMemoryBytes=[long]$memory;tieredCompilation=$false;startedUtc=[DateTimeOffset]::UtcNow.ToString('O')} |
        ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $intent -Encoding utf8
    $env:PYTHONPATH=(Resolve-Path 'python').Path
    $env:PYTHONDONTWRITEBYTECODE='1'
    $env:OPENBLAS_NUM_THREADS='1'
    $env:OMP_NUM_THREADS='1'
    $env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE='true'
    $env:DOTNET_TieredCompilation='0'

    foreach($fixture in $fixtures){
        $n=$fixture.fieldBits
        dotnet "$bin/AdaptiveRho.Cli.dll" chapter4-full-transition main $n $fixture.path "$timingDir/transition-$n.json"
        if($LASTEXITCODE -ne 0){throw "Main timing failed for $n-bit field"}
    }
    .venv/Scripts/python.exe $script main $inputDir --source $timingDir --output $export
    if($LASTEXITCODE -ne 0){throw 'Independent full transition readback failed'}
} finally {
    Pop-Location
}
