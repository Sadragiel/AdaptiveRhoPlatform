# Local experiment platform operator guide

## What this runs

The local platform executes the complete chain: candidate generation, spectral
evaluation, accepted-model validation, hierarchical selection, distinguished-
point search, controller simulation, and result reduction. It writes only
under `AdaptiveRhoPlatform/artifacts/local/<experiment-id>`.

The current execution mode is `host-with-verified-images`: scientific commands
run through the pinned host toolchain, while the same applications are packaged
as immutable Docker images and checked under CPU/RAM limits. This avoids making
a false claim that the smoke evidence came from container-native execution.

## Prerequisites and clean-machine bootstrap

- Windows PowerShell 7 or Windows PowerShell 5.1;
- .NET SDK 8.0.202 selected by `global.json`;
- Python 3.12 with the project `.venv` populated from
  `tooling/python/requirements-readiness.lock`;
- Docker Desktop with Linux containers and at least 8 GB RAM;
- Git; no AWS credentials are needed.

From `AdaptiveRhoPlatform/`, first run the extended gate once. Besides checking
the code, it deterministically creates and verifies the accepted calibration
model required by the smoke pipeline:

```powershell
& '.\scripts\test-extended.ps1'
& '.\scripts\build-local-images.ps1'
```

Image construction downloads several GB on a clean machine. The experiment
itself is bounded by the limits in its configuration; the smoke defaults are
20 MB output and 600 seconds.

## Submit and inspect

Launch the smoke experiment with one command:

```powershell
& '.\scripts\run-local-smoke.ps1' -Action submit
```

Read machine-readable status or the final bundle:

```powershell
& '.\scripts\run-local-smoke.ps1' -Action status
& '.\scripts\run-local-smoke.ps1' -Action inspect
```

The final files are in `artifacts/local/step12-smoke/bundle`. The same four
files are copied under `object-store/<bundle-sha256>` to model immutable,
content-addressed artifact storage.

## Failure, resume, and cancellation

To prove restart behavior on a new experiment, copy a profile, give it a unique
`experiment_id` and matching output paths, then inject a one-time failure:

```powershell
& '.\scripts\run-local-smoke.ps1' -Action submit -Config 'configs/local/my-run.json' -InjectFailureBefore dp
& '.\scripts\run-local-smoke.ps1' -Action resume -Config 'configs/local/my-run.json'
```

Resume validates every recorded stage manifest and recomputes the first invalid
stage plus its dependants. Abrupt process termination leaves a PID lock; if the
PID is no longer alive, the next resume safely removes the stale lock.
Cancellation is cooperative at stage boundaries:

```powershell
& '.\scripts\run-local-smoke.ps1' -Action cancel -Config 'configs/local/my-run.json'
& '.\scripts\run-local-smoke.ps1' -Action resume -Config 'configs/local/my-run.json'
```

## Local API and shutdown

Start only the control plane:

```powershell
docker compose -f '.\containers\compose.yaml' up -d --no-build control-server
Invoke-RestMethod 'http://127.0.0.1:5080/health'
Invoke-RestMethod 'http://127.0.0.1:5080/api/experiments/step12-smoke'
```

Request cancellation with `POST /api/experiments/{id}/cancel`. Stop the local
service cleanly with:

```powershell
docker compose -f '.\containers\compose.yaml' down
```

The API binds only to loopback and contains no authentication. Do not expose it
to a network; authentication belongs to the AWS control plane.

## Profiles and operating limits

- `step12-smoke.json`: 512 walks, 20 MB, 10 minutes; acceptance and debugging.
- `step12-integration.json`: 1,024 walks, 40 MB, 20 minutes; restart/integration checks.
- `step12-local-production.json`: 8,192 walks, 100 MB, 60 minutes; deliberate local runs.

These are hard process-output/time guards, not forecasts of scientific
completion. Never place secrets in configs or artifacts. To start a logically
new run, create a new experiment ID and output root; do not delete or overwrite
an evidence bundle.

## Artifact layout

- `metadata/state.json`: durable lifecycle and stage hashes;
- `metadata/runtime-configs/`: fully resolved stage inputs;
- `observability/events.jsonl`: structured command and failure events;
- `observability/metrics.jsonl` and `traces.jsonl`: stage observations;
- `stages/`: generator, spectral, and selection artifacts;
- `dp/`: durable collision database and verified recovery result;
- `controller/`: bounded adaptation trace;
- `bundle/`: final result row, dependencies, and manifest;
- `object-store/`: immutable copy addressed by bundle manifest hash.

The file-backed queue/metadata/object adapters model semantics needed by AWS,
but do not test network partitions, IAM, multi-host races, SQS visibility, S3
consistency, or DynamoDB conditional writes. Those are explicit Steps 13-14 gaps.
