import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { parseStageArtifactV2, scientificStagesV2 } from './scientific-work-contract-v2.js';

type GateStore = Pick<ScientificCampaignStoreV2, 'inspect' | 'bindWorkflow' | 'inspectWorkflow' | 'completed' | 'cancel'>;
/** Trusted workflow-only gate. Never grants task launches or accepts scientific output. */
export async function scientificWorkflowGateV2(value: unknown, store: GateStore, now = Math.floor(Date.now() / 1000)) {
  const e = value as any;
  if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).sort().join(',') !== 'execution_arn,operation,request'
    || !['begin', 'verify', 'cancel'].includes(e.operation) || !Number.isSafeInteger(now) || now < 0
    || typeof e.execution_arn !== 'string' || !/^arn:aws:states:us-east-1:[0-9]{12}:execution:adaptive-rho-dev-scientific-v2:[A-Za-z0-9_-]{1,80}$/.test(e.execution_arn)
    || /[\r\n]/.test(e.execution_arn)) throw new Error('invalid workflow gate request');
  const r = e.request;
  const keys = e.operation === 'verify' ? ['schema_version','experiment_id','configuration_hash','stage','artifact'] : ['schema_version','experiment_id','configuration_hash'];
  if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).sort().join(',') !== keys.sort().join(',')
    || r.schema_version !== '2.0.0' || typeof r.experiment_id !== 'string' || !/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(r.experiment_id)
    || typeof r.configuration_hash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(r.configuration_hash)) throw new Error('invalid workflow identity');
  if (e.operation === 'begin') {
    await store.bindWorkflow(r.experiment_id, r.configuration_hash, e.execution_arn);
    return { schema_version: '2.0.0', experiment_id: r.experiment_id, configuration_hash: r.configuration_hash, results: {} };
  }
  await store.inspectWorkflow(r.experiment_id, r.configuration_hash, e.execution_arn);
  if (e.operation === 'cancel') { await store.cancel(r.experiment_id); return { cancelled: true }; }
  const current = await store.inspect(r.experiment_id);
  if (current.registration.configurationHash !== r.configuration_hash || current.state.cancelled || now >= current.state.deadline)
    throw new Error('inactive workflow campaign');
  if (!scientificStagesV2.includes(r.stage)) throw new Error('invalid workflow stage');
  const ref = parseStageArtifactV2(r.artifact, r.experiment_id, r.configuration_hash, r.stage);
  if (JSON.stringify(await store.completed(r.experiment_id, r.stage)) !== JSON.stringify(ref))
    throw new Error('callback is not the accepted stage result');
  return { verified: true };
}
