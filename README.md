# Adaptive Rho Platform

Adaptive Rho Platform implements candidate-scored, spectrally informed r-adding Pollard Rho experiments. The C# code implements finite-field and elliptic-curve arithmetic, walk kernels, solvers and workers. Python handles context generation, spectral analysis, model training, selection and scientific validation. TypeScript and AWS CDK define the cloud infrastructure and runtime integrations.

[Architecture](architecture/README.md) · [Local platform guide](docs/operations/LOCAL_PLATFORM.md)

## Toolchain

| Tool | Used for |
| --- | --- |
| Git and PowerShell 7 on Windows | Checkout, build scripts and the S6–S8 supervisor. The supervisor uses Windows process and file-lock APIs. |
| .NET 8 SDK | C# solution, tests and workers. Install the SDK selected by [global.json](global.json), currently 8.0.202 with patch roll-forward. |
| Python 3.12 | Scientific pipeline, study operator, verifiers and exports. The project lock includes CPU PyTorch, ONNX Runtime and Matplotlib. Matplotlib generates the final PDF. |
| Node.js 22 or later and npm | TypeScript, AWS CDK and infrastructure tests. Use the versions resolved by the [npm lockfile](infra/package-lock.json). |
| Docker with Linux containers | Image builds, extended parity tests and SageMath fixture regeneration. |
| AWS CLI v2 | AWS authentication and cloud study operations. |

The commands below use PowerShell. Start in the repository root.

~~~powershell
python --version
dotnet --version
node --version
npm --version

python -m venv .venv
$Python = (Resolve-Path '.venv/Scripts/python.exe').Path
& $Python -m pip install -r tooling/python/requirements-readiness.lock
& $Python -m pip install -e ./python
& $Python -m pip check
~~~

## Verify and run locally

Run the C# and Python checks, then check TypeScript and synthesize the infrastructure using the script's dummy account. The infrastructure gate also audits npm dependencies. These checks require package registry access on a fresh machine.

~~~powershell
& ./scripts/test-fast.ps1
& ./scripts/test-step13.ps1
~~~

With Docker running in Linux container mode, use the extended gate to prepare the calibration model and then run the local smoke experiment. Outputs go under `artifacts/local/step12-smoke/`.

~~~powershell
& ./scripts/test-extended.ps1
& ./scripts/build-local-images.ps1
& ./scripts/run-local-smoke.ps1 -Action submit
& ./scripts/run-local-smoke.ps1 -Action status
& ./scripts/run-local-smoke.ps1 -Action inspect
~~~

To continue an interrupted local smoke experiment, use `./scripts/run-local-smoke.ps1 -Action resume` with the same configuration and experiment identity.

Some infrastructure scripts and tests in the full gates use private deployment fixtures. Obtain the matching fixtures from the maintainer if the gate reports a missing file or import. The study measurement tests included in this checkout run without AWS.

~~~powershell
& $Python -m unittest discover -s research/chapter4 -p test_cloud_measurement.py
~~~

The study owner supplies the frozen grid and input manifests in the authorized execution package. With the matching `protocol/` beside the package scripts, run `verify_frozen_main_grid.py` from that package. It validates the inputs and writes a local readback under `protocol/`. Transfer the CSV files byte for byte so their SHA-256 checks pass.

The ECS phase-reuse tests also need the accepted `bits-36.json` and `bits-40.json` calibration references. Obtain the reference bundle and verify its checksums before placing the two files in `research/chapter4/local/ecs-phase-reuse-qualification/` in your own checkout. Then run both test modules.

~~~powershell
& $Python -m unittest discover -s research/chapter4 -p 'test_*.py'
~~~

## Configure AWS

### Configure a local SSO profile

Use a dedicated AWS dev account and the permission set approved for your work. Obtain the IAM Identity Center start URL and SSO region from your administrator. The SSO region comes from the identity directory. The study runtime currently expects the workload region `us-east-1`. Use the profile name `adaptive-rho-source` to match the supervisor's SSO renewal instructions.

~~~powershell
aws --version
aws configure sso --profile adaptive-rho-source
aws sso login --profile adaptive-rho-source
$env:AWS_PROFILE = 'adaptive-rho-source'
$env:AWS_REGION = 'us-east-1'
aws sts get-caller-identity --profile $env:AWS_PROFILE --region $env:AWS_REGION
~~~

Compare the returned account and role with your approved deployment record. Keep SSO settings, cached credentials and account-specific release material outside Git. [AWS CLI SSO setup](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html)

### Prepare a new dev account

This checkout contains the platform code and the operator scripts. To run S6–S8 in another AWS account, first qualify a release for that account. The study owner supplies the matching private protocol, frozen inputs and release material separately.

1. Set up IAM Identity Center access and CDK bootstrap for the target account and Region. Use an administrator for bootstrap and initial deployment. Use a separate operator role for the study, with the trust and resource scopes verified for that account. [AWS CDK deployment guide](https://docs.aws.amazon.com/cdk/v2/guide/deploy.html)
2. Prepare the control and execution stacks. They require versioned S3 storage, ECR images, an ECS Fargate task definition and cluster, a Step Functions workflow, a DynamoDB ledger and run journal, and scheduled watchdog and stop controls. [Infrastructure code](infra/README.md)
3. Supply the account and Region bindings in the private release package. Bind the broker to an exact qualified Lambda version, the worker to an exact task definition and image digest, and inputs and results to exact S3 versions and checksums. The current scripts resolve the administration package at `tmp/chapter4-local-work/ch4-research-one-time-admin/` relative to the root of the expected workspace layout. It contains an account-specific `make_template.py` and the matching `study-scope.json`. The checked-in `research/chapter4/admin/` contains portable source files. Obtain the remaining account-bound modules, manifests and build artifacts from the release maintainer or prepare and review equivalents for your account.
4. Review the generated CloudFormation templates and change sets before deployment. Confirm workload is idle, the watchdog and stop path pass qualification, and the study ledger and AWS Budgets have enough room for the next reservation plus costs still awaiting reconciliation. Qualify the ECS profiles and package worker on a small approved run before admitting the full study.
5. Record the qualified broker, worker, workflow, watchdog, release checksums and receipts together. Keep the release journals on durable storage private to the study. Existing deployment receipts belong to the account, artifacts and run identities they describe.

For a **qualified administrator package**, this command checks the admin prerequisites. Supply the path to the reviewed installer together with its adjacent inventory, template and ZIP. Obtain those inputs as part of the private release package.

~~~powershell
$AdminInstaller = Read-Host 'Full path to the qualified install_admin.py'
& $Python $AdminInstaller
~~~

## Operate S6–S8

Run these commands from the repository root. Set `$Study` to the **qualified execution package** for your account, obtained separately from the checkout. Keep that package in the workspace layout provided with the release. It contains the matching protocol, frozen study scope, status checker, qualification and recovery modules, and the original `technical/` journal. The runner resolves the administration modules and release artifacts through this layout. The argument `$Repository` points to the platform source used for local reference verification.

For a new Stage A deployment, take `MEDIUM_CALIBRATION_RUN_PREFIX`, `MEDIUM_STOP_CONTROL_RETRY` and `MEDIUM_STOP_CONTROL_WITNESS` from the approved private release configuration. Set the retry and witness identities consistently in the operator and deployed components that handle stop-control. The extended retry and witness behavior requires an exact configured identity.

~~~powershell
$Repository = (Resolve-Path '.').Path
$Study = (Resolve-Path (Read-Host 'Path to your qualified S6–S8 execution package')).Path
~~~

### Preflight and status

Before authorizing the first run of the full study, use the release preflight. It checks release bindings, ledger, budget and watchdog state. For an armed study, use the status command to inspect progress and write a local readback receipt. It can also verify an explicit run identity from the frozen grid with `--verify <experiment-id>`.

~~~powershell
& $Python (Join-Path $Study 'arm_ch4_main_series.py') preflight
& $Python (Join-Path $Study 'check_ch4_study_progress.py')
~~~

### Start or recover the study

For a qualified new study with preflight PASS and approved budget, the driver arms the release, runs S6 then S7 then S8, and calls the final exporter. This command can start paid AWS workloads.

~~~powershell
& $Python (Join-Path $Study 'continue_ch4_repaired_main.py') $Repository
~~~

If a runner is already active, use the status command. After an interruption, use the same account, release and journal. Renew expired SSO credentials, then let the supervisor reconcile the journal and AWS before continuing. Use the resumed runner as the sole writer for that study. If reconciliation reports ambiguous state, inspect the existing intent and execution before submitting another start.

~~~powershell
aws sso login --profile adaptive-rho-source
& $Python (Join-Path $Study 'supervise_ch4_main.py') $Repository --resume
~~~

### Export results

Use a separate destination for each export. Omit `--final` for a provisional CSV/LaTeX snapshot. Use `--final` once every run has been reconciled and all task records required by the release are available. Final export also writes the raw evidence ZIP, figures, PDF report and a SHA-256 manifest. It uses `financial-readback.json` if it is already present in the destination. Otherwise it attempts a read-only AWS financial reconciliation.

~~~powershell
$Exporter = Join-Path $Study 'export_ch4_aws_results.py'
$FinalOutput = Join-Path $Repository 'artifacts/chapter4/export-final'
& $Python $Exporter (Join-Path $Repository 'artifacts/chapter4/export-preview')
& $Python $Exporter $FinalOutput --final
~~~

Verify the SHA-256 manifest before sharing the export.

~~~powershell
$Manifest = Get-Content -LiteralPath (Join-Path $FinalOutput 'manifest.json') -Raw | ConvertFrom-Json
foreach ($Artifact in $Manifest.artifacts) {
    $File = Join-Path $FinalOutput $Artifact.path
    $Digest = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
    if ("sha256:$Digest" -ne $Artifact.sha256) { throw "Checksum mismatch for $($Artifact.path)" }
}
~~~

The CSV preserves missing ECS measurements, terminal failures and task outcomes. The report distinguishes observed AWS charges, internal reserves and modeled run costs.
