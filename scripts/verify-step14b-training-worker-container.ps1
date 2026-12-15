[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
$env:PYTHONPATH=Join-Path $taskRoot 'python'
$image='sha256:6c2d4f5b98f66d77f3b0a180b0f382960c8266b9e363d7d40440e9922741eaf5'
& docker image inspect $image --format '{{.Id}}'
if($LASTEXITCODE){throw 'Pinned image unavailable; no pull attempted'}
$workspace=& (Join-Path $taskRoot '.venv/Scripts/python.exe') (Join-Path $PSScriptRoot 'verify-step14b-training-worker-local.py') --prepare-only
if($LASTEXITCODE){throw 'Fixture preparation failed'}
$expectedRoot=[IO.Path]::GetFullPath((Join-Path $taskRoot 'artifacts/step14b'))+[IO.Path]::DirectorySeparatorChar
$workspace=[IO.Path]::GetFullPath($workspace)
if(-not $workspace.StartsWith($expectedRoot) -or (Split-Path -Leaf $workspace) -notmatch '^training-worker-[a-f0-9]{32}$'){throw 'Unexpected workspace'}
$name='adaptive-rho-training-'+[Guid]::NewGuid().ToString('N')
$source=Join-Path $taskRoot 'python'
try{
 & docker run --name $name --pull never --network none --cpus 1 --memory 2g --pids-limit 256 --read-only --cap-drop ALL --security-opt no-new-privileges --user '65532:65532' --tmpfs '/tmp:rw,nosuid,size=128m' --mount "type=bind,src=$workspace,dst=/work" --mount "type=bind,src=$workspace/artifacts/generation,dst=/work/artifacts/generation,readonly" --mount "type=bind,src=$workspace/artifacts/evaluation,dst=/work/artifacts/evaluation,readonly" --mount "type=bind,src=$source,dst=/opt/science,readonly" --workdir /work --env 'PYTHONPATH=/opt/science' --env 'HOME=/tmp' --env 'OMP_NUM_THREADS=1' --env 'MKL_NUM_THREADS=1' --env 'OPENBLAS_NUM_THREADS=1' --entrypoint python $image -c "import signal,runpy; signal.alarm(90); runpy.run_module('adaptive_rho.scientific_training_worker_v2',run_name='__main__')" --workspace /work --configuration /work/training.json | Tee-Object -FilePath (Join-Path $workspace 'container.log')
 if($LASTEXITCODE){throw 'Container training failed; output retained'}
 if(-not (Test-Path -LiteralPath (Join-Path $workspace 'artifacts/training/v2-training-lineage.json'))){throw 'Missing completion receipt'}
 Write-Output "TRAINING_CONTAINER_PASS $workspace"
}finally{
 # Remove only our uniquely named test container; retain every result file.
 & docker rm $name
}
