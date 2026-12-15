import { contentHash, type WorkIdentity } from './cloud-worker-contract.js';
import { isMediumStopControlWitness, mediumCalibrationPhase } from './medium-calibration-admission.js';

export const mediumProfile = 'medium-calibration.1';
export const mediumFixedWork = 262144;
export const mediumCohort = 'sha256:19a3c2c7b4b4ad2f283f11e5bd3a53df93d4feb75e9befc99032f137956ebc2d';
const units = [
  { id: 'local-medium-36-60', hash: 'sha256:927577821ac60b8351e3e35d263f6ce80195ea0006d7734a2216b7cf3d512f4d',
    configuration: 'sha256:a4458bcb866057d386ffd2f9845255899c6e6f863b5f3aef40945f5440b31e37',
    p: 166146323731n, q: 41536580933n, generator: [61090080668n, 88342143401n], target: [63999258606n, 26714016407n] },
  { id: 'local-medium-40-59', hash: 'sha256:ad70f13045cbabdba470660d64eb92e04ef55252eb48f8e2649093d0c17e24cb',
    configuration: 'sha256:1ebcdcfee3a3831f190292131f6df2eb73ffbb07e7772c7139405158477697da',
    p: 2469736892107n, q: 617434223027n, generator: [2129872694715n, 139698197490n], target: [922641943990n, 550782687342n] },
] as const;

type Point = readonly [bigint, bigint] | null;
function multiply(k: bigint, base: Point, p: bigint): Point {
  const mod = (v: bigint) => ((v % p) + p) % p;
  function inverse(n: bigint) {
    let a = mod(n), exponent = p - 2n, value = 1n;
    for (; exponent > 0n; exponent >>= 1n, a = mod(a * a)) if (exponent & 1n) value = mod(value * a);
    return value;
  }
  function add(a: Point, b: Point): Point {
    if (!a || !b) return a ?? b;
    if (a[0] === b[0] && mod(a[1] + b[1]) === 0n) return null;
    const slope = a[0] === b[0] ? mod((3n * a[0] ** 2n + 1n) * inverse(2n * a[1]))
      : mod((b[1] - a[1]) * inverse(b[0] - a[0]));
    const x = mod(slope ** 2n - a[0] - b[0]);
    return [x, mod(slope * (a[0] - x) - a[1])];
  }
  let result: Point = null;
  for (; k > 0n; k >>= 1n, base = add(base, base)) if (k & 1n) result = add(result, base);
  return result;
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const fields = (value: any, keys: string) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === keys;
const digest = (value: unknown) => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value) && value.length === 71;
const integer = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isSafeInteger(value)
  && value >= min && value <= max;
function document(bytes: Uint8Array) {
  if (bytes.byteLength < 1 || bytes.byteLength > 32768) throw new Error('stage A artifact size');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

export function mediumInput(experimentId: string, imageDigest: string) {
  mediumCalibrationPhase(experimentId);
  if (!digest(imageDigest)) throw new Error('stage A image digest absent');
  const input = encode({ schema_version: mediumProfile, experiment_id: experimentId,
    phase: experimentId.endsWith('-calibration') ? 'calibration' : 'stop-control', cohort_sha256: mediumCohort,
    image_digest: imageDigest, units: units.map(({ id, hash }) => ({ id, context_sha256: hash })) });
  return { input, work: { experimentId, taskClass: 'execution', configurationHash: contentHash(input) } as const };
}

export function parseMediumInput(input: Uint8Array, work: WorkIdentity, imageDigest: string) {
  const expected = mediumInput(work.experimentId, imageDigest);
  if (work.taskClass !== 'execution' || expected.work.configurationHash !== work.configurationHash
    || !expected.input.equals(Buffer.from(input))) throw new Error('stage A exact input mismatch');
}

export function mediumUnit(partition: number) {
  if (partition !== 0 && partition !== 1) throw new Error('invalid stage A partition');
  return units[partition].id;
}

// Coordinates independently derived by the reference affine verifier on the two pinned contexts.
const witnessPoints = [
  ['81552923006', '161649123957'], ['122085409942', '985096446615'],
] as const;
const witnessSchema = 'medium-stop-control-witness.1';

export function makeMediumStopControlWitness(work: WorkIdentity, partition: number) {
  mediumUnit(partition);
  if (!isMediumStopControlWitness(work.experimentId)) throw new Error('unreviewed stop-control witness');
  const unit = units[partition];
  const point = multiply(4096n, unit.generator, unit.p);
  if (!point) throw new Error('medium stop-control witness point absent');
  return encode({ schema_version: witnessSchema, experiment_id: work.experimentId, context_sha256: unit.hash,
    input_sha256: work.configurationHash, partition_index: partition, point: point.map(String) });
}

export function checkMediumWorkerResult(raw: Uint8Array, work: WorkIdentity, partition: number) {
  mediumUnit(partition);
  const unit = units[partition], value = document(raw);
  if (isMediumStopControlWitness(work.experimentId)) {
    const expected = encode({ schema_version: witnessSchema, experiment_id: work.experimentId, context_sha256: unit.hash,
      input_sha256: work.configurationHash, partition_index: partition, point: witnessPoints[partition] });
    if (!Buffer.from(raw).equals(expected)) throw new Error('medium stop-control witness identity or point mismatch');
    return { context_id: unit.id, context_sha256: unit.hash, fixed_transitions: 0, search_transitions: 0,
      status: 'control_ready', metrics: null };
  }
  if (!fields(value, 'configuration,metrics,search,throughput')) throw new Error('invalid stage A result shape');
  const { configuration, throughput, search, metrics } = value;
  const upperRoot = BigInt(Math.ceil(Math.sqrt(Number(unit.q))));
  const maximumWork = Number(8n * upperRoot);
  if (!configuration || configuration.context_sha256 !== unit.hash || configuration.fixed_transitions !== mediumFixedWork
    || configuration.total_transition_limit !== maximumWork || configuration.walk !== 'affine-baseline'
    || configuration.detector !== 'floyd' || configuration.distinguished_bits !== 8 || configuration.search_restarts !== 4)
    throw new Error('stage A result configuration mismatch');
  const sorted = (node: any): any => Array.isArray(node) ? node.map(sorted)
    : node && typeof node === 'object' ? Object.fromEntries(Object.keys(node).sort().map(key => [key, sorted(node[key])])) : node;
  const configHash = contentHash(encode(sorted(configuration)));
  if (configHash !== unit.configuration) throw new Error('stage A reviewed configuration hash mismatch');
  for (const phase of [throughput, search]) {
    if (!fields(phase, 'campaign_id,configuration_sha256,context_id,context_sha256,discrete_log,manifest_sha256,schema_version,status,transitions,unit_id')
      || phase.schema_version !== mediumProfile || phase.campaign_id !== work.experimentId || phase.context_id !== unit.id
      || phase.unit_id !== unit.id || phase.context_sha256 !== unit.hash || phase.manifest_sha256 !== mediumCohort
      || phase.configuration_sha256 !== configHash) throw new Error('stage A result provenance mismatch');
  }
  if (throughput.status !== 'throughput_complete' || throughput.transitions !== mediumFixedWork || throughput.discrete_log !== null
    || !integer(search.transitions, 0, maximumWork - mediumFixedWork) || !['timeout','work_limit','uninformative','solved'].includes(search.status)
    || !fields(metrics, 'fixed_distinguished_points,rss_bytes_at_finish,search_and_finalize_ns,setup_ns,throughput_ns')
    || !integer(metrics.fixed_distinguished_points, 0, mediumFixedWork) || !integer(metrics.rss_bytes_at_finish, 1, 2147483648)
    || !integer(metrics.throughput_ns, 1, 240e9) || !integer(metrics.setup_ns, 0, 240e9)
    || !integer(metrics.search_and_finalize_ns, 0, 240e9)) throw new Error('stage A result outside reviewed bounds');
  if (search.status === 'solved') {
    if (search.transitions === 0 || typeof search.discrete_log !== 'string' || !/^(0|[1-9][0-9]{0,11})$/.test(search.discrete_log)
      || /[\r\n]/.test(search.discrete_log)) throw new Error('invalid stage A scalar');
    const k = BigInt(search.discrete_log);
    const point = k < unit.q ? multiply(k, unit.generator, unit.p) : null;
    if (!point || point[0] !== unit.target[0] || point[1] !== unit.target[1]) throw new Error('stage A independent equation failed');
  } else if (search.discrete_log !== null) throw new Error('stage A unexpected scalar');
  return { context_id: unit.id, context_sha256: unit.hash, fixed_transitions: throughput.transitions,
    search_transitions: search.transitions, status: search.status, metrics };
}

export function mediumPartitionResult(input: Uint8Array, work: WorkIdentity, imageDigest: string, partition: number, raw: Uint8Array) {
  parseMediumInput(input, work, imageDigest);
  checkMediumWorkerResult(raw, work, partition);
  return encode({ schema_version: mediumProfile, experiment_id: work.experimentId, input_sha256: work.configurationHash,
    image_digest: imageDigest, partition_index: partition, result_base64: Buffer.from(raw).toString('base64') });
}

export function readMediumPartitionResult(bytes: Uint8Array, work: WorkIdentity, imageDigest: string, partition: number) {
  const row = document(bytes);
  if (!fields(row, 'experiment_id,image_digest,input_sha256,partition_index,result_base64,schema_version')
    || row.schema_version !== mediumProfile || row.experiment_id !== work.experimentId || row.input_sha256 !== work.configurationHash
    || row.image_digest !== imageDigest || row.partition_index !== partition || typeof row.result_base64 !== 'string')
    throw new Error('stage A partition identity mismatch');
  const raw = Buffer.from(row.result_base64, 'base64');
  if (raw.toString('base64') !== row.result_base64) throw new Error('stage A result encoding mismatch');
  return checkMediumWorkerResult(raw, work, partition);
}
