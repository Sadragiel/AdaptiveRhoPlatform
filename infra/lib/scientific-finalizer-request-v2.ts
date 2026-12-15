import { parseScientificWorkV2, parseStageArtifactV2, scientificStagesV2,
  type ScientificStageV2, type StageArtifactV2 } from './scientific-work-contract-v2.js';

export interface FinalizerRequestV2 {
  schema_version: '2.0.0';
  stage: ScientificStageV2;
  mode: 'initial' | 'resume';
  body: string;
  proposed: StageArtifactV2;
  executionArn: string;
  validatorDeadline: number;
  deadline: number;
}

/** One canonical wire representation. Contains a callback capability: never log
 * event/body/serialized bytes. AWS routing, grant and validator pins are host-owned. */
export function encodeFinalizerRequestV2(value: FinalizerRequestV2): Buffer {
  const bytes = Buffer.from(JSON.stringify(value));
  return Buffer.from(JSON.stringify(parseFinalizerRequestV2(bytes, false)));
}
export function parseFinalizerRequestV2(bytes: Uint8Array, canonical = true): Readonly<FinalizerRequestV2> {
  if (!bytes.length || bytes.length > 65536) throw new Error('invalid finalizer request size');
  let r: any;
  try { r = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('invalid finalizer request encoding'); }
  const keys = ['schema_version','stage','mode','body','proposed','executionArn','validatorDeadline','deadline'];
  if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).length !== keys.length
    || keys.some(k => !Object.hasOwn(r,k)) || r.schema_version !== '2.0.0'
    || !scientificStagesV2.includes(r.stage) || !['initial','resume'].includes(r.mode)
    || typeof r.body !== 'string' || typeof r.executionArn !== 'string'
    || !/^arn:aws:states:us-east-1:[0-9]{12}:execution:[A-Za-z0-9_-]{1,80}:[A-Za-z0-9_-]{1,80}$/.test(r.executionArn)
    || !Number.isSafeInteger(r.validatorDeadline) || r.validatorDeadline < 1
    || !Number.isSafeInteger(r.deadline) || r.deadline < r.validatorDeadline)
    throw new Error('invalid finalizer request fields');
  const work = parseScientificWorkV2(r.body,r.stage);
  if (!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(work.experiment_id))
    throw new Error('invalid finalizer campaign');
  const proposed = parseStageArtifactV2(r.proposed,work.experiment_id,work.configuration_hash,r.stage);
  const result: FinalizerRequestV2 = { schema_version:'2.0.0',stage:r.stage,mode:r.mode,body:r.body,
    proposed,executionArn:r.executionArn,validatorDeadline:r.validatorDeadline,deadline:r.deadline };
  if (canonical && !Buffer.from(bytes).equals(Buffer.from(JSON.stringify(result))))
    throw new Error('noncanonical finalizer request');
  return Object.freeze(result);
}
