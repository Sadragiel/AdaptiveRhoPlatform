param([Parameter(Mandatory)][ValidateSet('observer','dispatcher','controller')][string]$Kind)
$ErrorActionPreference = 'Stop'
# Local deterministic artifacts only; no AWS access, credentials, invocation or upload.
$infraRoot = Split-Path $PSScriptRoot -Parent
$platformRoot = Split-Path $infraRoot -Parent
$outputRoot = Join-Path $platformRoot ('artifacts/step14b/upstream-' + $Kind + '-package-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $outputRoot
Add-Type -AssemblyName System.IO.Compression
$receipts = @()
foreach ($iteration in 1,2) {
    $folder = Join-Path $outputRoot "build-$iteration"
    $null = New-Item -ItemType Directory -Path $folder
    $bundle = Join-Path $folder 'index.js'
    $zipPath = Join-Path $folder "$Kind.zip"
    & node (Join-Path $infraRoot 'node_modules/esbuild/bin/esbuild') (Join-Path $infraRoot "lambda/scientific-upstream-$Kind-v2.ts") --bundle --platform=node --target=node22 --format=cjs --legal-comments=none "--outfile=$bundle"
    if ($LASTEXITCODE -ne 0) { throw 'Upstream bundling failed' }
    $stream = [System.IO.File]::Open($zipPath,[System.IO.FileMode]::CreateNew)
    try {
        $archive = [System.IO.Compression.ZipArchive]::new($stream,[System.IO.Compression.ZipArchiveMode]::Create,$true)
        try {
            $entry = $archive.CreateEntry('index.js',[System.IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
            $target = $entry.Open(); $source = [System.IO.File]::OpenRead($bundle)
            try { $source.CopyTo($target) } finally { $source.Dispose(); $target.Dispose() }
        } finally { $archive.Dispose() }
    } finally { $stream.Dispose() }
    $bundleHash = (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant()
    $verify = [System.IO.Compression.ZipArchive]::new([System.IO.File]::OpenRead($zipPath),[System.IO.Compression.ZipArchiveMode]::Read)
    try {
        if ($verify.Entries.Count -ne 1 -or $verify.Entries[0].FullName -ne 'index.js') { throw 'Unexpected ZIP entries' }
        $entryStream = $verify.Entries[0].Open(); $sha = [System.Security.Cryptography.SHA256]::Create()
        try { $entryHash = [BitConverter]::ToString($sha.ComputeHash($entryStream)).Replace('-','').ToLowerInvariant() }
        finally { $entryStream.Dispose(); $sha.Dispose() }
        if ($entryHash -ne $bundleHash) { throw 'ZIP differs from bundle' }
    } finally { $verify.Dispose() }
    $receipts += [PSCustomObject]@{zip="build-$iteration/$Kind.zip";bundleSha256=$bundleHash;sha256=(Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant();bytes=(Get-Item -LiteralPath $zipPath).Length}
}
if ($receipts[0].sha256 -ne $receipts[1].sha256 -or $receipts[0].bundleSha256 -ne $receipts[1].bundleSha256) { throw 'Repeated builds differ; do not publish' }
$namespace = if ($Kind -eq 'dispatcher') { 'launching-dispatcher' } else { $Kind }
$manifest = [PSCustomObject]@{schema='14B.scientific-upstream-package.1';kind=$Kind;uploaded=$false;repeatedBuildsMatch=$true;runtimeVerified=$false;
    entrypoint="infra/lambda/scientific-upstream-$Kind-v2.ts";nodeVersion=(& node --version);powershellVersion=$PSVersionTable.PSVersion.ToString();
    lockSha256=(Get-FileHash -LiteralPath (Join-Path $infraRoot 'package-lock.json') -Algorithm SHA256).Hash.ToLowerInvariant();
    packagerSha256=(Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant();
    key="scientific-v2/$namespace/$($receipts[0].sha256).zip";builds=$receipts}
$manifestPath = Join-Path $outputRoot 'manifest.json'
$file = [System.IO.File]::Open($manifestPath,[System.IO.FileMode]::CreateNew)
try { $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes(($manifest | ConvertTo-Json -Depth 6)); $file.Write($bytes,0,$bytes.Length) } finally { $file.Dispose() }
[PSCustomObject]@{directory=$outputRoot;manifest=$manifestPath;sha256=$receipts[0].sha256;bytes=$receipts[0].bytes;uploaded=$false} | ConvertTo-Json
