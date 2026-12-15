import { requireScientificPilotTimingV2, type ScientificPilotTimingBindingV2 } from './scientific-pilot-timing-v2.js';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { contentHash, WorkIdentity, validateIdentity } from './cloud-worker-contract.js';
import { StageHandler } from './cloud-worker-runner.js';
import { BoundedProcessError, classifyChildException } from './worker-failure.js';
import { parseEpochWorkPlan } from './epoch-work-plan.js';

export interface BundleFile { base64: string; sha256: string }
export interface ScientificBundle {
  schema_version: '14A.1'; experiment_id: string; configuration_hash: string;
  code_revision: string; context: BundleFile; policy: BundleFile;
  settings: { walk_count: number; distinguished_bits: number; max_segment_steps: number };
}
function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid scientific object');
  return value as Record<string, any>;
}
function fields(value: Record<string, any>, names: string[]) {
  if (Object.keys(value).sort().join(',') !== [...names].sort().join(',')) throw new Error('unexpected scientific fields');
}
function file(value: unknown): Buffer {
  const f = object(value); fields(f, ['base64', 'sha256']);
  if (typeof f.base64 !== 'string' || f.base64.length > 4 * 1024 * 1024 || typeof f.sha256 !== 'string') throw new Error('invalid scientific file');
  const bytes = Buffer.from(f.base64, 'base64');
  if (!bytes.length || bytes.toString('base64') !== f.base64 || contentHash(bytes) !== f.sha256) throw new Error('scientific file hash mismatch');
  return bytes;
}
export function parseScientificBundle(bytes: Uint8Array, work: WorkIdentity, revision: string) {
  validateIdentity(work);
  if (work.taskClass !== 'execution' || bytes.byteLength > 12 * 1024 * 1024) throw new Error('unsupported scientific work');
  const b = object(JSON.parse(Buffer.from(bytes).toString('utf8')));
  fields(b, ['schema_version', 'experiment_id', 'configuration_hash', 'code_revision', 'context', 'policy', 'settings']);
  if (b.schema_version !== '14A.1' || b.experiment_id !== work.experimentId || b.configuration_hash !== work.configurationHash
    || !/^[a-f0-9]{40}$/.test(revision) || b.code_revision !== revision) throw new Error('scientific provenance mismatch');
  const contextBytes = file(b.context), policyBytes = file(b.policy);
  const context = object(JSON.parse(contextBytes.toString('utf8'))), policy = object(JSON.parse(policyBytes.toString('utf8')));
  const walk = object(policy.walk_configuration);
  if (context.schema_version !== '1.0.0' || policy.schema_version !== '1.0.0' || policy.configuration_hash !== work.configurationHash)
    throw new Error('scientific configuration mismatch');
  for (const name of ['context_id', 'curve_id', 'subgroup_id'])
    if (typeof context[name] !== 'string' || !context[name] || context[name] !== walk[name]) throw new Error('scientific context mismatch');
  const settings = object(b.settings); fields(settings, ['walk_count', 'distinguished_bits', 'max_segment_steps']);
  for (const [name, maximum] of [['walk_count', 4096], ['distinguished_bits', 32], ['max_segment_steps', 65536]] as const)
    if (!Number.isSafeInteger(settings[name]) || settings[name] < (name === 'walk_count' ? 2 : 1) || settings[name] > maximum)
      throw new Error('scientific workload exceeds reviewed local bound');
  return { bundle: b as ScientificBundle, contextBytes, policyBytes };
}

export interface ProcessSpec { executable: string; args: string[]; cwd: string; timeoutMilliseconds: number; signal: AbortSignal }
/** No shell, no inherited AWS credentials, bounded output, force kill on abort.
 * Only trusted adapters construct ProcessSpec; never expose it to queue input. */
export async function runBoundedProcess(spec: ProcessSpec): Promise<void> {
  return runProcess(spec, 600_000);
}

export async function runBoundedPilotShard(spec: ProcessSpec, binding: ScientificPilotTimingBindingV2,
  campaign: string): Promise<void> {
  const timing = requireScientificPilotTimingV2(binding, campaign);
  const [dll, command, plan, workspaceFlag, workspace, shardFlag, shard] = spec.args;
  if (spec.args.length !== 7 || !isAbsolute(dll) || command !== 'run-pilot-shard' || !isAbsolute(plan)
    || workspaceFlag !== '--workspace' || workspace !== spec.cwd || shardFlag !== '--shard'
    || (shard !== '0' && shard !== '1')) throw new Error('invalid scientific pilot shard command');
  return runProcess(spec, timing.workerSeconds * 1000);
}

async function runProcess(spec: ProcessSpec, maximumMilliseconds: number): Promise<void> {
  if (!isAbsolute(spec.executable) || !isAbsolute(spec.cwd) || !Number.isSafeInteger(spec.timeoutMilliseconds)
    || spec.timeoutMilliseconds < 1 || spec.timeoutMilliseconds > maximumMilliseconds) throw new Error('invalid process bounds');
  spec.signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    // Numeric non-root container UIDs may have no passwd entry. .NET TLS needs
    // a resolvable home for certificate-store handling. Use this task's private
    // writable workspace, never the operator's home or mounted credential store.
    const env: NodeJS.ProcessEnv = { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', HOME: spec.cwd };
    for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'DOTNET_ROOT']) if (process.env[key]) env[key] = process.env[key];
    // ECS supplies this relative URI, not static access keys. Only shared AWS
    // mode needs task-role credentials; a fixed path prevents arbitrary SSRF.
    if (spec.args.includes('run-shared') && spec.args.at(-1) === 'aws') {
      const uri = process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
      if (!uri || !/^\/v2\/credentials\/[a-f0-9-]+$/.test(uri)) { reject(new BoundedProcessError('credentials')); return; }
      env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI = uri;
      env.AWS_REGION = 'us-east-1';
    }
    const child = spawn(spec.executable, spec.args, { cwd: spec.cwd, shell: false, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], env });
    let failure: BoundedProcessError | undefined, outputBytes = 0;
    // Bounded transient prefix only; never attach raw stderr to an error or log.
    let stderrPrefix = Buffer.alloc(0);
    const kill = (reason: 'timeout' | 'cancelled' | 'output-limit') => {
      failure ??= new BoundedProcessError(reason); child.kill('SIGKILL');
    };
    const stop = () => kill('cancelled');
    const timeout = setTimeout(() => kill('timeout'), spec.timeoutMilliseconds);
    spec.signal.addEventListener('abort', stop, { once: true });
    if (spec.signal.aborted) stop();
    const consume = (bytes: Buffer) => { outputBytes += bytes.length; if (outputBytes > 65536) kill('output-limit'); };
    child.stdout.on('data', consume); child.stderr.on('data', (bytes: Buffer) => {
      consume(bytes);
      if (stderrPrefix.length < 1024) stderrPrefix = Buffer.concat([stderrPrefix, bytes.subarray(0, 1024 - stderrPrefix.length)]);
    });
    child.on('error', () => { failure ??= new BoundedProcessError('spawn'); });
    child.on('close', (code, signal) => {
      clearTimeout(timeout); spec.signal.removeEventListener('abort', stop);
      const childException = classifyChildException(stderrPrefix.toString('utf8'));
      stderrPrefix.fill(0); stderrPrefix = Buffer.alloc(0);
      if (failure || code !== 0) reject(failure ?? new BoundedProcessError('exit', code ?? undefined, signal ?? undefined, childException)); else resolve();
    });
  });
}

export interface ScientificRuntime { dotnetPath: string; workerDll: string; workerDllSha256: string;
  codeRevision: string; workspaceRoot: string; timeoutSeconds: number;
  shared?: { endpoint: string; partitionIndex: 0 | 1 }; imageDigest?: string;
  epoch?: { canonicalPlan: string; wireHash: string; rootAdmissionId: string; launchToken: string } }
export function executionHandler(runtime: ScientificRuntime): StageHandler {
  runtime = { ...runtime, shared: runtime.shared ? { ...runtime.shared } : undefined };
  if (![runtime.dotnetPath, runtime.workerDll, runtime.workspaceRoot].every(isAbsolute)
    || !/^sha256:[a-f0-9]{64}$/.test(runtime.workerDllSha256) || !/^[a-f0-9]{40}$/.test(runtime.codeRevision)
    || !Number.isSafeInteger(runtime.timeoutSeconds) || runtime.timeoutSeconds < 1 || runtime.timeoutSeconds > 600)
    throw new Error('invalid scientific runtime');
  if (runtime.shared && ((runtime.shared.partitionIndex !== 0 && runtime.shared.partitionIndex !== 1)
    || (runtime.shared.endpoint !== 'aws' && !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(runtime.shared.endpoint)))) throw new Error('invalid shared runtime');
  if (runtime.imageDigest !== undefined && !/^sha256:[a-f0-9]{64}$/.test(runtime.imageDigest)) throw new Error('invalid image provenance');
  // Copy trusted host scope before asynchronous execution. This is NOT admission.
  const epoch = runtime.epoch ? { ...runtime.epoch } : undefined;
  const epochPlan = epoch ? parseEpochWorkPlan(epoch.canonicalPlan, epoch.wireHash) : undefined;
  if (epoch && (!runtime.shared || !runtime.imageDigest || runtime.shared.partitionIndex >= epochPlan!.logical_partitions
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(epoch.rootAdmissionId) || /[\r\n]/.test(epoch.rootAdmissionId)
    || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(epoch.launchToken) || /[\r\n]/.test(epoch.launchToken)))
    throw new Error('invalid epoch runtime scope');
  return async (input, work, signal) => {
    signal.throwIfAborted();
    const parsed = parseScientificBundle(input, work, runtime.codeRevision);
    if (epochPlan && Math.floor(Date.now() / 1000) >= epochPlan.deadline_unix_seconds) throw new Error('epoch deadline elapsed');
    if (epochPlan && (work.experimentId !== epochPlan.experiment_id || work.configurationHash !== epochPlan.configuration_hash
      || parsed.bundle.settings.distinguished_bits !== epochPlan.distinguished_bits)) throw new Error('epoch scientific input mismatch');
    if (contentHash(await readFile(runtime.workerDll)) !== runtime.workerDllSha256) throw new Error('scientific runtime hash mismatch');
    await mkdir(runtime.workspaceRoot, { recursive: true });
    const workspace = await mkdtemp(join(runtime.workspaceRoot, 'execution-'));
    await mkdir(join(workspace, 'artifacts', 'input'), { recursive: true });
    await writeFile(join(workspace, 'artifacts', 'input', 'context.json'), parsed.contextBytes, { flag: 'wx' });
    await writeFile(join(workspace, 'artifacts', 'input', 'policy.json'), parsed.policyBytes, { flag: 'wx' });
    const settings = { schema_version: '1.0.0', runner_version: 'step14a.1', experiment_id: work.experimentId,
      context_path: 'artifacts/input/context.json', selected_policy_path: 'artifacts/input/policy.json',
      expected_policy_sha256: parsed.bundle.policy.sha256, output_root: 'artifacts/output', worker_count: 1,
      ...parsed.bundle.settings, batch_size: epochPlan?.batch_size ?? 16, queue_capacity: 8, lease_milliseconds: 30000,
      max_lease_attempts: Math.min(3, epochPlan?.restart_limit ?? 3), durable_store: false };
    const config = join(workspace, 'run.json'); await writeFile(config, JSON.stringify(settings), { flag: 'wx' });
    const timeoutSeconds = epochPlan ? Math.min(runtime.timeoutSeconds, epochPlan.deadline_unix_seconds - Math.ceil(Date.now() / 1000)) : runtime.timeoutSeconds;
    if (timeoutSeconds < 1) throw new Error('epoch deadline elapsed');
    const args = [runtime.workerDll, runtime.shared ? 'run-shared' : 'run', config,
      '--workspace', workspace, '--timeout-seconds', String(timeoutSeconds)];
    if (runtime.shared) args.push('--partition-index', String(runtime.shared.partitionIndex), '--partition-count', String(epochPlan?.logical_partitions ?? 2),
      '--code-revision', runtime.codeRevision, '--dynamodb', runtime.shared.endpoint);
    await runBoundedProcess({ executable: runtime.dotnetPath, args, cwd: workspace,
      timeoutMilliseconds: timeoutSeconds * 1000, signal });
    signal.throwIfAborted();
    const resultFiles: Record<string, BundleFile> = {};
    for (const name of ['result.json', 'manifest.json', 'runtime.json']) {
      const path = join(workspace, 'artifacts', 'output', name);
      if ((await stat(path)).size > 1024 * 1024) throw new Error('scientific output exceeds bound');
      const bytes = await readFile(path); resultFiles[name] = { base64: bytes.toString('base64'), sha256: contentHash(bytes) };
    }
    const manifest = JSON.parse(Buffer.from(resultFiles['manifest.json'].base64, 'base64').toString('utf8'));
    if (manifest.result_sha256 !== resultFiles['result.json'].sha256 || manifest.configuration_hash !== work.configurationHash
      || manifest.experiment_id !== work.experimentId || manifest.selected_policy_sha256 !== parsed.bundle.policy.sha256
      || manifest.runner_version !== 'step14a.1' || manifest.complete !== true) throw new Error('scientific result linkage mismatch');
    return Buffer.from(JSON.stringify({ schema_version: epoch ? '14B.epoch-result.1' : '14A.1', experiment_id: work.experimentId,
      ...(epoch ? { campaign_id: epochPlan!.campaign_id, epoch_id: epochPlan!.epoch_id, root_admission_id: epoch.rootAdmissionId,
        launch_token: epoch.launchToken, wire_plan_hash: epoch.wireHash, execution_profile_hash: epochPlan!.execution_profile_hash,
        partition_count: epochPlan!.logical_partitions } : {}),
      configuration_hash: work.configurationHash, code_revision: runtime.codeRevision, worker_dll_sha256: runtime.workerDllSha256,
      input_sha256: contentHash(input), context_sha256: parsed.bundle.context.sha256, policy_sha256: parsed.bundle.policy.sha256,
      image_digest: runtime.imageDigest ?? null, partition_index: runtime.shared?.partitionIndex ?? null,
      files: resultFiles }));
  };
}
