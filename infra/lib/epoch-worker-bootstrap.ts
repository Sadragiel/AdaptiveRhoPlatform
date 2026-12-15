import { get } from 'node:http';
import { EpochResultStore } from './epoch-result-store.js';
import { EpochInputArtifacts } from './epoch-input-artifacts.js';
import { executeEpochAssignment, EpochWorkerRuntime } from './epoch-worker.js';

export type MetadataReader = (url: string, signal: AbortSignal) => Promise<unknown>;
function metadataBase(uri: string) {
  // Only the task-local v4 endpoint; no credentials, proxy, DNS, redirect or arbitrary URL.
  if (typeof uri !== 'string' || !/^http:\/\/169\.254\.170\.2\/v4\/[A-Za-z0-9-]{1,160}$/.test(uri) || /[\r\n]/.test(uri))
    throw new Error('invalid task metadata endpoint');
  return uri;
}

/** Native HTTP ignores proxy environment variables. Total time/body are bounded. */
export const readTaskMetadata: MetadataReader = async (url, parent) => {
  metadataBase(url.endsWith('/task') ? url.slice(0, -5) : url);
  parent.throwIfAborted();
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(5000)]);
    const req = get(url, { signal, agent: false, headers: { Accept: 'application/json' } }, response => {
      if (response.statusCode !== 200) {
        response.resume(); req.destroy(); reject(new Error('task metadata HTTP failure')); return;
      }
      const parts: Buffer[] = []; let size = 0;
      response.on('data', (part: Buffer) => {
        size += part.length;
        if (size > 64 * 1024) { req.destroy(new Error('task metadata too large')); return; }
        parts.push(part);
      });
      response.on('error', () => reject(new Error('task metadata read failed')));
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); }
        catch { reject(new Error('task metadata JSON invalid')); }
      });
    });
    req.on('error', () => reject(new Error('task metadata unavailable')));
  });
};

/** Discovery is evidence from the trusted ECS endpoint, not cryptographic attestation.
 * The durable claim still requires this exact task ARN to be attached beforehand. */
export async function discoverEpochTask(uri: string, dispatch: { cluster: string; task_definition: string; image_digest: string },
  signal: AbortSignal, read: MetadataReader = readTaskMetadata) {
  const base = metadataBase(uri), d = { ...dispatch };
  if (!/^arn:aws:ecs:us-east-1:[0-9]{12}:cluster\/adaptive-rho-dev-execution$/.test(d.cluster)
    || !/^arn:aws:ecs:us-east-1:[0-9]{12}:task-definition\/adaptive-rho-dev-[a-z-]+:[1-9][0-9]*$/.test(d.task_definition)
    || d.cluster.split(':')[4] !== d.task_definition.split(':')[4]
    || !/^sha256:[a-f0-9]{64}$/.test(d.image_digest) || /[\r\n]/.test(d.cluster + d.task_definition + d.image_digest))
    throw new Error('invalid metadata expectation');
  signal.throwIfAborted();
  const container: any = await read(base, signal), task: any = await read(base + '/task', signal);
  signal.throwIfAborted();
  const prefix = d.cluster.replace(':cluster/', ':task/') + '/';
  const workers = Array.isArray(task?.Containers) ? task.Containers.filter((c: any) => c?.Name === 'worker') : [];
  const family = d.task_definition.split('/')[1].split(':');
  if (!container || container.Name !== 'worker' || container.Type !== 'NORMAL'
    || typeof container.DockerId !== 'string' || !container.DockerId || container.ImageID !== d.image_digest
    || container.KnownStatus !== 'RUNNING' || container.DesiredStatus !== 'RUNNING'
    || !task || typeof task.TaskARN !== 'string' || !task.TaskARN.startsWith(prefix)
    || !/^[a-f0-9]{32}$/.test(task.TaskARN.slice(prefix.length)) || /[\r\n]/.test(task.TaskARN)
    || ![d.cluster, 'adaptive-rho-dev-execution'].includes(task.Cluster)
    || task.Family !== family[0] || String(task.Revision) !== family[1]
    || task.LaunchType !== 'FARGATE' || task.KnownStatus !== 'RUNNING' || task.DesiredStatus !== 'RUNNING'
    || task.Limits?.CPU !== 1 || task.Limits?.Memory !== 2048
    || workers.length !== 1 || workers[0].DockerId !== container.DockerId
    || workers[0].ImageID !== d.image_digest || workers[0].Type !== 'NORMAL'
    || workers[0].KnownStatus !== 'RUNNING' || workers[0].DesiredStatus !== 'RUNNING')
    throw new Error('task metadata differs from pinned dispatch');
  return task.TaskARN as string;
}

/** Internal bootstrap, not enabled in the deployed CLI. No caller-supplied task ARN. */
export async function bootstrapEpochWorker(store: EpochResultStore, inputs: EpochInputArtifacts, root: string, token: string,
  runtime: EpochWorkerRuntime, metadataUri: string, signal: AbortSignal, now: () => number,
  read: MetadataReader = readTaskMetadata) {
  signal.throwIfAborted();
  const r = { ...runtime };
  const dispatch = await store.inspectDispatch(root, token), d = JSON.parse(dispatch.canonical);
  if (r.imageDigest !== d.image_digest) throw new Error('runtime image differs from dispatch');
  const taskArn = await discoverEpochTask(metadataUri, d, signal, read);
  return executeEpochAssignment(store, inputs, root, token, taskArn, r, signal, now);
}
