import { lstat, readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { contentHash } from './cloud-worker-contract.js';
import { executionHandler, ScientificRuntime, parseScientificBundle } from './scientific-worker.js';
import { ScientificDpBoundaryV2, validateScientificDpBoundaryV2, scientificAssemblyHashV2, scientificDpStorageScopeV2 } from './scientific-dp-scope-v2.js';

/** Local-only bridge to the existing two-process DP store. No AWS route until
 * v2 collision-scope IAM, routing and the deployment gate are reviewed. Host
 * must materialize/claim/monitor through bootstrapScientificWorkerV2. */
export function scientificExecutionPartitionV2(runtime: Omit<ScientificRuntime, 'workspaceRoot' | 'shared' | 'epoch'>,
  endpoint: string, experiment: string, configurationHash: string) {
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint)
    || !/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(experiment)
    || !/^sha256:[a-f0-9]{64}$/.test(configurationHash)) throw new Error('invalid local execution host');
  return executionPartition(runtime, endpoint, experiment, configurationHash);
}
/** Local implementation of future AWS route. No CLI/deployment wiring yet.
 * Boundary is host-owned and must match reviewed per-campaign worker IAM. */
export function scientificCloudExecutionPartitionV2(runtime: Omit<ScientificRuntime, 'workspaceRoot' | 'shared' | 'epoch'>,
  boundary: ScientificDpBoundaryV2) {
  const b = { ...boundary }; validateScientificDpBoundaryV2(b);
  if (runtime.codeRevision !== b.codeRevision || !runtime.imageDigest) throw new Error('cloud DP runtime differs from boundary');
  return executionPartition(runtime, 'aws', b.campaign, b.configurationHash, b);
}
function executionPartition(runtime: Omit<ScientificRuntime, 'workspaceRoot' | 'shared' | 'epoch'>,
  endpoint: string, experiment: string, configurationHash: string, boundary?: ScientificDpBoundaryV2) {
  runtime = { ...runtime };
  return async (workspace: string, signal: AbortSignal, configuration: string) => {
    signal.throwIfAborted();
    const read = async (relative: string) => {
      if (!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(relative)
        || relative.split('/').some(s => s === '.' || s === '..')) throw new Error('invalid execution input path');
      const root = resolve(workspace), path = resolve(root, relative);
      if (!path.startsWith(root + sep)) throw new Error('execution path escaped');
      let current = root;
      for (const part of relative.split('/')) {
        current = join(current, part);
        if ((await lstat(current)).isSymbolicLink()) throw new Error('symlink execution input');
      }
      const info = await lstat(path);
      if (!info.isFile() || info.size > 1048576) throw new Error('execution input bound');
      return readFile(path);
    };
    const configBytes = await readFile(configuration), settings = JSON.parse(configBytes.toString('utf8'));
    if (Object.keys(settings).sort().join(',') !== ['schema_version', 'experiment_id', 'configuration_hash', 'partition_index',
      'partition_count', 'walk_count', 'distinguished_bits', 'max_segment_steps', 'policy'].sort().join(',')
      || settings.schema_version !== '2.0.0' || settings.experiment_id !== experiment || settings.configuration_hash !== configurationHash
      || ![0, 1].includes(settings.partition_index) || settings.partition_count !== 2 || settings.walk_count !== 64
      || settings.distinguished_bits !== 3 || settings.max_segment_steps !== 1024 || settings.policy !== 'multi_criteria')
      throw new Error('execution settings exceed fixed smoke profile');
    const heldBytes = await read('artifacts/selection/v2-held-out.json'), held = JSON.parse(heldBytes.toString('utf8'));
    if (!Number.isSafeInteger(held.context_index) || held.context_index < 0 || held.context_index > 9)
      throw new Error('invalid held-out context index');
    const context = await read(`artifacts/generation/${held.context_path}`);
    if (contentHash(context) !== held.context_sha256 || JSON.parse(context.toString('utf8')).split !== 'test')
      throw new Error('held-out context hash/split mismatch');
    const policy = await read(`artifacts/selection/context-${String(held.context_index).padStart(6, '0')}/selected-configurations/multi_criteria.json`);
    if (boundary) {
      if (await scientificAssemblyHashV2(runtime.workerDll) !== boundary.assemblyHash) throw new Error('cloud DP assembly inventory mismatch');
      scientificDpStorageScopeV2(boundary, JSON.parse(context.toString('utf8')), JSON.parse(policy.toString('utf8')));
    }
    const walkHash = JSON.parse(policy.toString('utf8')).configuration_hash;
    const file = (bytes: Buffer) => ({ base64: bytes.toString('base64'), sha256: contentHash(bytes) });
    const work = { experimentId: experiment, taskClass: 'execution' as const, configurationHash: walkHash };
    const bundle = Buffer.from(JSON.stringify({ schema_version: '14A.1', experiment_id: experiment, configuration_hash: walkHash,
      code_revision: runtime.codeRevision, context: file(context), policy: file(policy),
      settings: { walk_count: 64, distinguished_bits: 3, max_segment_steps: 1024 } }));
    parseScientificBundle(bundle, work, runtime.codeRevision);
    const handler = executionHandler({ ...runtime, workspaceRoot: workspace,
      shared: { endpoint, partitionIndex: settings.partition_index } });
    const result = await handler(bundle, work, signal);
    if (contentHash(await readFile(configuration)) !== contentHash(configBytes)) throw new Error('execution settings changed');
    signal.throwIfAborted();
    return Object.freeze({ result, lineage: Object.freeze({ schema_version: '2.0.0', stage: 'execution',
      experiment_id: experiment, configuration_hash: configurationHash, walk_configuration_hash: walkHash,
      settings_sha256: contentHash(configBytes), held_out_sha256: contentHash(heldBytes),
      context_sha256: contentHash(context), policy_sha256: contentHash(policy), result_sha256: contentHash(result),
      partition_index: settings.partition_index, partition_count: 2 }) });
  };
}
