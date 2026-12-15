import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { contentHash } from './cloud-worker-contract.js';

export interface ScientificDpBoundaryV2 { campaign: string; configurationHash: string; codeRevision: string; assemblyHash: string }
export function validateScientificDpBoundaryV2(b: ScientificDpBoundaryV2) {
  if (!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(b.campaign)
    || !/^sha256:[a-f0-9]{64}$/.test(b.configurationHash) || !/^[a-f0-9]{40}$/.test(b.codeRevision)
    || !/^[a-f0-9]{64}$/.test(b.assemblyHash) || /[\r\n]/.test(Object.values(b).join('')))
    throw new Error('invalid scientific DP boundary');
}
/** Matches Program.cs ordinal filename sorting and filename:sha256 joined by LF.
 * Folder contents are host-owned immutable image files, not queue inputs. */
export async function scientificAssemblyHashV2(workerDll: string) {
  const dir = dirname(workerDll), names = (await readdir(dir)).filter(n => n.endsWith('.dll')).sort();
  if (!names.includes(basename(workerDll)) || names.length > 256) throw new Error('invalid assembly inventory');
  const lines: string[] = [];
  for (const name of names) {
    if (!/^[A-Za-z0-9_.-]+\.dll$/.test(name)) throw new Error('invalid assembly filename');
    const path = join(dir, name), info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 100000000) throw new Error('invalid assembly file');
    lines.push(`${name}:${contentHash(await readFile(path)).slice(7)}`);
  }
  return contentHash(Buffer.from(lines.join('\n'))).slice(7);
}
export function scientificDpStorageScopeV2(b: ScientificDpBoundaryV2, context: any, policy: any) {
  validateScientificDpBoundaryV2(b);
  const walk = policy?.walk_configuration;
  for (const key of ['context_id', 'curve_id', 'subgroup_id']) {
    if (typeof context?.[key] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(context[key])
      || /[\r\n]/.test(context[key]) || context[key] !== walk?.[key]) throw new Error('invalid DP mathematical identity');
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(policy?.configuration_hash) || /[\r\n]/.test(policy.configuration_hash))
    throw new Error('invalid DP walk hash');
  return [b.campaign, context.context_id, context.curve_id, context.subgroup_id, policy.configuration_hash,
    'dp-shared-14A.1', b.codeRevision, b.assemblyHash].join('|');
}
/** Offline proposal: no Scan/Query/Delete or control-table write rights. Campaign
 * ID is bound immutably to its configuration by admission. The three identity
 * fields and selected walk hash are generated inside the pipeline, hence wildcard
 * middle; campaign prefix and exact code/assembly suffix fence the entire scope. */
export function scientificDpIamV2(account: string, b: ScientificDpBoundaryV2) {
  validateScientificDpBoundaryV2(b);
  if (!/^[0-9]{12}$/.test(account) || /[\r\n]/.test(account)) throw new Error('invalid DP account');
  return { Sid: 'ScientificCampaignPointsOnly', Effect: 'Allow', Action: ['dynamodb:GetItem', 'dynamodb:PutItem'],
    Resource: `arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-distinguished-points`,
    Condition: { StringEquals: { 'aws:RequestedRegion': 'us-east-1' }, Null: { 'dynamodb:LeadingKeys': 'false' },
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [`${b.campaign}|*|dp-shared-14A.1|${b.codeRevision}|${b.assemblyHash}`] } } };
}
