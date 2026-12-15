param([ValidateSet('finalizer','gate')][string]$Kind='finalizer')
$ErrorActionPreference = 'Stop'
# Local build output only; never uploads or modifies a pre-existing directory.
$infraRoot = Split-Path $PSScriptRoot -Parent
$platformRoot = Split-Path $infraRoot -Parent
$outputRoot = Join-Path $platformRoot ('artifacts/step14b/' + $Kind + '-package-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $outputRoot
$bundle = Join-Path $outputRoot 'index.js'
$zipPath = Join-Path $outputRoot ($Kind+'.zip')
$entrypoint = if ($Kind -eq 'gate') { 'lambda/scientific-workflow-gate-handler.ts' } else { 'lambda/scientific-finalizer-v2.ts' }
& node (Join-Path $infraRoot 'node_modules/esbuild/bin/esbuild') (Join-Path $infraRoot $entrypoint) --bundle --platform=node --target=node22 --format=cjs --legal-comments=none "--outfile=$bundle"
if ($LASTEXITCODE -ne 0) { throw 'Finalizer bundling failed' }
Add-Type -AssemblyName System.IO.Compression
$stream = [System.IO.File]::Open($zipPath, [System.IO.FileMode]::CreateNew)
try {
    $archive = [System.IO.Compression.ZipArchive]::new($stream, [System.IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        $entry = $archive.CreateEntry('index.js', [System.IO.Compression.CompressionLevel]::Optimal)
        $entry.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
        $target = $entry.Open()
        $source = [System.IO.File]::OpenRead($bundle)
        try { $source.CopyTo($target) } finally { $source.Dispose(); $target.Dispose() }
    } finally { $archive.Dispose() }
} finally { $stream.Dispose() }
$digest = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$verify = [System.IO.Compression.ZipArchive]::new([System.IO.File]::OpenRead($zipPath), [System.IO.Compression.ZipArchiveMode]::Read)
try {
    if ($verify.Entries.Count -ne 1 -or $verify.Entries[0].FullName -ne 'index.js') { throw 'Unexpected ZIP entries' }
    $entryStream = $verify.Entries[0].Open()
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $entryDigest = [BitConverter]::ToString($sha.ComputeHash($entryStream)).Replace('-', '').ToLowerInvariant() }
    finally { $entryStream.Dispose(); $sha.Dispose() }
    if ($entryDigest -ne (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant()) { throw 'ZIP content differs from bundle' }
} finally { $verify.Dispose() }
[PSCustomObject]@{ zip = $zipPath; sha256 = $digest; bytes = (Get-Item -LiteralPath $zipPath).Length; key = if ($Kind -eq 'gate') { "$digest.zip" } else { "scientific-v2/finalizer/$digest.zip" }; uploaded = $false } | ConvertTo-Json
