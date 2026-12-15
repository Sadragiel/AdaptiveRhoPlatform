import { scientificRuntimeResourcesV2 } from './scientific-runtime-resources-v2.js';
import type { ScientificDpBoundaryV2 } from './scientific-dp-scope-v2.js';
import { contentHash } from './cloud-worker-contract.js';

/** Pure local preview from an operator-supplied JSON template. No AWS clients,
 * stack update or deployment authority. Live inventory/change-set review remain
 * mandatory: intrinsic names and resources outside this template are not resolved. */
export function scientificRuntimePreviewV2(baseJson: string, account: string, boundary: ScientificDpBoundaryV2) {
  const base = JSON.parse(baseJson);
  const object = (x: any) => x !== null && typeof x === 'object' && !Array.isArray(x);
  if (!object(base) || !object(base.Resources) || Object.keys(base.Resources).length === 0
    || 'Transform' in base || Object.values(base.Resources).some((r: any) => !object(r) || typeof r.Type !== 'string'))
    throw new Error('expected nonempty resolved CloudFormation JSON template');
  const added = scientificRuntimeResourcesV2(account, boundary);
  const naming: Record<string, string> = {
    'AWS::IAM::Role': 'RoleName', 'AWS::Logs::LogGroup': 'LogGroupName', 'AWS::ECS::TaskDefinition': 'Family',
  };
  for (const [id, next] of Object.entries(added)) {
    if (Object.hasOwn(base.Resources, id) || Object.hasOwn(base.Parameters ?? {}, id))
      throw new Error('runtime logical ID already exists; refusing replacement');
    const field = naming[next.Type];
    for (const old of Object.values(base.Resources) as any[]) {
      if (old.Type === next.Type && old.Properties?.[field] === next.Properties[field])
        throw new Error('runtime physical name already exists in base template');
    }
  }
  const template = { ...base, Resources: { ...base.Resources, ...added } };
  return { template, baseSha256: contentHash(Buffer.from(baseJson)),
    templateSha256: contentHash(Buffer.from(JSON.stringify(template))),
    additions: Object.keys(added), preservedResources: Object.keys(base.Resources),
    liveInventoryRequired: true as const, executionAuthorized: false as const };
}
