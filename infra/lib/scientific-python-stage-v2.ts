import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { ScientificHostV2, bootstrapScientificWorkerV2 } from './scientific-worker-bootstrap-v2.js';
import { MetadataReader, readTaskMetadata } from './epoch-worker-bootstrap.js';
import { TrainingRuntimeV2, GenerationRuntimeV2, scientificGenerationHandlerV2, scientificTrainingHandlerV2, scientificSelectionHandlerV2, scientificEvaluationHandlerV2, scientificReductionHandlerV2 } from './scientific-training-handler-v2.js';
import { publishScientificResultV2 } from './scientific-result-publisher-v2.js';
import { parseScientificBoundWorkV2 as parseScientificWorkV2 } from './scientific-work-contract-v2.js';
import { contentHash } from './cloud-worker-contract.js';

/** Concrete stages stay monitored THROUGH publication. Acceptance remains a
 * separate trusted host operation after verified ECS STOPPED, not child exit. */
export async function runScientificPythonStageV2(store: ScientificCampaignStoreV2, body: string,
  stage: 'training' | 'selection' | 'evaluation' | 'generation' | 'reduction', attempt: string, host: ScientificHostV2, runtime: TrainingRuntimeV2 | GenerationRuntimeV2,
  objects: { read(key: string, version: string, signal?: AbortSignal): Promise<Uint8Array>;
    putIfAbsent(key: string, bytes: Uint8Array, signal: AbortSignal): Promise<string> },
  signal: AbortSignal, clock = () => Math.floor(Date.now() / 1000), metadata: MetadataReader = readTaskMetadata) {
  signal.throwIfAborted();
  host = { ...host };
  const work = parseScientificWorkV2(body, stage);
  const handler = stage === 'generation' ? scientificGenerationHandlerV2(runtime as GenerationRuntimeV2, work.experiment_id)
    : (stage === 'reduction' ? scientificReductionHandlerV2 : stage === 'evaluation' ? scientificEvaluationHandlerV2 : stage === 'training' ? scientificTrainingHandlerV2 : scientificSelectionHandlerV2)(runtime, work.experiment_id);
  return bootstrapScientificWorkerV2(store, body, stage, attempt, host, objects.read.bind(objects), signal,
    async (workspace, current, configuration) => {
      const output = await handler(workspace, current, configuration);
      const files = [];
      for (const f of output.files) {
        current.throwIfAborted();
        const bytes = await readFile(join(output.directory, f.path));
        if (bytes.length !== f.bytes || contentHash(bytes) !== f.sha256) throw new Error('output changed before publication');
        files.push({ path: f.path, bytes });
      }
      const artifact = await publishScientificResultV2(body, stage, host.image_digest, files, {
        read: objects.read.bind(objects), putIfAbsent: objects.putIfAbsent.bind(objects),
        async guard() {
          current.throwIfAborted();
          const snapshot = await store.inspect(work.experiment_id), owner = snapshot.state.attempts.find(a => a.id === attempt);
          if (snapshot.state.cancelled || clock() >= snapshot.state.deadline || !owner || owner.stopped || !owner.taskArn)
            throw new Error('inactive publication owner');
          await store.inspectWorkerClaim(body, stage, attempt, owner.taskArn);
        }
      }, current);
      return { output, artifact };
    }, clock, metadata);
}
