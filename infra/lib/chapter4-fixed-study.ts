import { contentHash, type WorkIdentity } from './cloud-worker-contract.js';

const schema = 'chapter4-cloud-fixed-work-shard.1';
const experiment = /^v2-medium-b-20261208([0-9]{6})-bits(36|40)-workers-([12])$/;
const phasedExperiment = /^v2-medium-s7q-[0-9]{14}-bits(36|40)-(static2|scheduled121)$/;
const sha = /^sha256:[0-9a-f]{64}$/;
export type FixedStudyMode = 'static-2' | 'scheduled-1-2-1';
type Study = { bits: number; workers: 1 | 2; mode?: FixedStudyMode };

// Match the immutable Python artifact contract, including its final LF.
export const fixedStudyRowsHash = (rows: unknown[]) => contentHash(Buffer.from(JSON.stringify(rows) + '\n'));
const exactKeys = (input: unknown, keys: string): input is Record<string, unknown> =>
  typeof input === 'object' && input !== null && !Array.isArray(input) && Object.keys(input).sort().join(',') === keys;

export function fixedStudyIdentity(id: string): Study | undefined {
  const phased = phasedExperiment.exec(id);
  if (phased && phased[0] === id) return { bits: Number(phased[1]), workers: 2,
    mode: phased[2] === 'static2' ? 'static-2' : 'scheduled-1-2-1' };
  const match = experiment.exec(id);
  if (!match || match[0] !== id) return undefined;
  return { bits: Number(match[2]), workers: Number(match[3]) as 1 | 2 };
}

export function fixedStudyPhase(mode: FixedStudyMode, phase: number) {
  if (!Number.isInteger(phase) || phase < 0 || phase > 2) throw Error('Invalid fixed study phase');
  return { offset: [0, 16, 48][phase], width: [16, 32, 16][phase],
    workers: (mode === 'static-2' || phase === 1 ? 2 : 1) as 1 | 2 };
}

function unsigned(value: unknown, maximum: bigint) {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,78})$/.test(value) && BigInt(value) <= maximum;
}

export function parseFixedStudyInput(bytes: Uint8Array, work: WorkIdentity) {
  const expected = fixedStudyIdentity(work.experimentId);
  if (!expected || work.taskClass !== 'execution' || contentHash(bytes) !== work.configurationHash || bytes.length > 32768)
    throw Error('Fixed study input identity mismatch');
  const payload: any = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (!exactKeys(payload, 'condition,context,input_sha256,repeat,schema,seed,treatment') || payload.schema !== schema
    || payload.treatment !== (expected.mode ?? `workers-${expected.workers}`) || !Number.isInteger(payload.condition)
    || Number(payload.condition) < 0 || Number(payload.condition) >= 30 || !Number.isInteger(payload.repeat)
    || Number(payload.repeat) < 0 || Number(payload.repeat) >= 10
    || typeof payload.input_sha256 !== 'string' || !sha.test(payload.input_sha256)
    || !unsigned(payload.seed, (1n << 256n) - 1n)) throw Error('Fixed study input differs from reviewed scope');
  const ctx: any = payload.context;
  if (!exactKeys(ctx, 'a,b,cofactor,context_id,field_bits,full_curve_order,generator,model_mode,modulus,split,subgroup_order,target')
    || ctx.a !== '1' || ctx.b !== '0' || ctx.cofactor !== '4' || ctx.model_mode !== 'weierstrass' || ctx.split !== 'test'
    || typeof ctx.context_id !== 'string' || !new RegExp(`^aws-medium-${expected.bits}-[0-9]{3}$`).test(ctx.context_id)
    || !unsigned(ctx.subgroup_order, (1n << BigInt(expected.bits)) - 1n)
    || !unsigned(ctx.modulus, (1n << 42n) - 1n) || !unsigned(ctx.full_curve_order, 1n << 42n))
    throw Error('Unsupported fixed study field');
  const q = BigInt(String(ctx.subgroup_order)), p = BigInt(String(ctx.modulus));
  if (q < 1n << BigInt(expected.bits - 1) || p !== 4n * q - 1n || ctx.field_bits !== p.toString(2).length || String(p + 1n) !== ctx.full_curve_order) throw Error('Fixed study field binding mismatch');
  for (const point of [ctx.generator, ctx.target]) {
    if (!exactKeys(point, 'x,y') || !unsigned(point.x, p - 1n) || !unsigned(point.y, p - 1n))
      throw Error('Malformed fixed study point');
    const x = BigInt(point.x as string), y = BigInt(point.y as string);
    if ((y*y - x*x*x - x) % p !== 0n) throw Error('Point outside fixed study curve');
  }
  return { payloadSha: work.configurationHash, contextId: ctx.context_id as string, seed: payload.seed as string,
    workers: expected.workers, mode: expected.mode };
}

export function readFixedStudyShard(bytes: Uint8Array, work: WorkIdentity, input: Uint8Array, partition: number, phase = 0) {
  const plan = parseFixedStudyInput(input, work);
  const bounds = plan.mode ? fixedStudyPhase(plan.mode, phase) : { offset: 0, width: 64, workers: plan.workers };
  if (!Number.isInteger(partition) || partition < 0 || partition >= bounds.workers || bytes.length > 128*1024 || (!plan.mode && phase !== 0))
    throw Error('Fixed study shard exceeds bounds');
  const row: any = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (!exactKeys(row, 'context_id,input_payload_sha256,lane,paired_seed,phase,rows,rows_sha256,rss_at_finish_bytes,schema,work_duration_ns')
    || row.schema !== schema || row.input_payload_sha256 !== plan.payloadSha || row.context_id !== plan.contextId
    || row.paired_seed !== plan.seed || row.phase !== phase || row.lane !== partition
    || !Number.isSafeInteger(row.work_duration_ns) || Number(row.work_duration_ns) <= 0 || Number(row.work_duration_ns) > 120e9
    || !Number.isSafeInteger(row.rss_at_finish_bytes) || Number(row.rss_at_finish_bytes) <= 0 || Number(row.rss_at_finish_bytes) > 2**31
    || !Array.isArray(row.rows) || row.rows.length !== bounds.width/bounds.workers
    || fixedStudyRowsHash(row.rows) !== row.rows_sha256)
    throw Error('Fixed study shard scope or provenance mismatch');
  for (const [offset, segment] of row.rows.entries()) {
    if (!Array.isArray(segment) || segment.length !== 4 || segment[0] !== bounds.offset+offset*bounds.workers+partition || segment[1] !== 192
      || !Array.isArray(segment[2]) || !Array.isArray(segment[3]))
      throw Error('Wrong fixed study segment inventory');
  }
  return { contextId: plan.contextId, phase, partition, transitions: row.rows.length*192, rows: row.rows,
    rssAtFinishBytes: row.rss_at_finish_bytes as number, workDurationNs: row.work_duration_ns as number };
}
