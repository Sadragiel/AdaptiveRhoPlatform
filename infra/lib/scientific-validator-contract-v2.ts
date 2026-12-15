import { parseStageArtifactV2, scientificStagesV2, type StageArtifactV2 } from './scientific-work-contract-v2.js';

/** Construct only from coordinator-owned proposed and accepted references.
 * This builder validates shape, NOT database acceptance or caller authority.
 * Settings/images remain in the trusted frozen host scope, never worker input. */
export function buildValidatorContractV2(proposed: StageArtifactV2, ancestors: readonly StageArtifactV2[]): Uint8Array {
  proposed = parseStageArtifactV2(proposed, proposed.experiment_id, proposed.configuration_hash, proposed.stage);
  const stages = scientificStagesV2.slice(0, scientificStagesV2.indexOf(proposed.stage));
  if (ancestors.length !== stages.length) throw new Error('incomplete semantic validator ancestry');
  const refs = ancestors.map((ref, i) => parseStageArtifactV2(ref, proposed.experiment_id, proposed.configuration_hash, stages[i]));
  refs.push(proposed);
  const bytes = Buffer.from(JSON.stringify({ schema_version: '2.0.0', stage: proposed.stage,
    experiment_id: proposed.experiment_id, configuration_hash: proposed.configuration_hash, refs }));
  if (bytes.byteLength > 65536) throw new Error('semantic contract exceeds transport limit');
  return bytes;
}
