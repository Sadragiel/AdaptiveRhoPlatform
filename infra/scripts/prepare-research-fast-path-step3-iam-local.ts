/** Read-only AWS IAM reconciliation plus local redacted before/after materialization.
 * This script never calls an AWS mutation API. The resulting files are review
 * material, not an executable policy packet. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { buildNewCampaignIamStageOne, nextResearchCampaign, nextTechnicalE2eCampaign } from '../lib/technical-e2e-new-campaign-iam.js';

assert.equal(process.argv.length, 2, 'no positional arguments');
const root = resolve(__dirname, '../..');
const account = process.env.CDK_DEFAULT_ACCOUNT;
assert.match(account ?? '', /^\d{12}$/, 'explicit account binding required');
const cli = (args: string[]) => JSON.parse(execFileSync('aws', [...args, '--profile', 'adaptive-rho-deploy',
  '--region', 'us-east-1', '--output', 'json', '--no-cli-pager'], { encoding: 'utf8', timeout: 30000 }));
const identity = cli(['sts', 'get-caller-identity']);
assert.equal(identity.Account, account);
assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
const names = ['AdaptiveRhoScientificCampaignOperatorDev', 'AdaptiveRhoPlatformCampaignRenewalReadOnly',
  'AdaptiveRhoPlatformCampaignRenewalPublication', 'AdaptiveRhoPlatformAdaptiveBaselineReadOnly'];
const expectedVersions: Record<string, string> = {
  AdaptiveRhoScientificCampaignOperatorDev: 'v7', AdaptiveRhoPlatformCampaignRenewalReadOnly: 'v6',
  AdaptiveRhoPlatformCampaignRenewalPublication: 'v6', AdaptiveRhoPlatformAdaptiveBaselineReadOnly: 'v18',
};
const sourcePath = join(root, 'artifacts/step14b/adaptive-release-permissions-3b0384b8-410d-4805-8d8d-aee9689f6c37/evidence.json');
const historical = JSON.parse(readFileSync(sourcePath, 'utf8')).readback.roles.AdaptiveRhoPlatformDeploymentRole.managed;
const policies: Record<string, any> = {};
const versionInventory: Record<string, { defaultVersion: string; versions: string[]; oldestNonDefault: string }> = {};
const redact = (value: unknown) => JSON.stringify(value).replaceAll(account!, '<ACCOUNT_ID>');
for (const name of names) {
  const arn = `arn:aws:iam::${account}:policy/${name}`;
  const meta = cli(['iam', 'get-policy', '--policy-arn', arn]).Policy;
  assert.equal(meta.DefaultVersionId, expectedVersions[name], `${name} default drift`);
  assert.equal(meta.AttachmentCount, 1, `${name} attachment drift`);
  const listed = cli(['iam', 'list-policy-versions', '--policy-arn', arn]).Versions;
  assert.equal(listed.length, 5, `${name} quota inventory changed`);
  const sorted = [...listed].sort((a, b) => Date.parse(a.CreateDate) - Date.parse(b.CreateDate));
  const oldest = sorted.find(v => !v.IsDefaultVersion);
  assert(oldest, `${name} non-default version absent`);
  const live = cli(['iam', 'get-policy-version', '--policy-arn', arn, '--version-id', meta.DefaultVersionId]).PolicyVersion.Document;
  const comparison = structuredClone(live);
  if (name === 'AdaptiveRhoScientificCampaignOperatorDev') {
    const row = comparison.Statement.find((v: any) => v.Sid === 'ReadExactCampaignAndSeptemberLedger');
    assert(row, 'operator read statement absent');
    const actual = row.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'];
    const old = historical[name].document.Statement.find((v: any) => v.Sid === row.Sid)
      .Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'];
    const extension = [nextTechnicalE2eCampaign, nextResearchCampaign].flatMap(campaign =>
      ['SCIENTIFIC_CAMPAIGN#', 'ADMISSION#', 'SCIENTIFIC_VALIDATOR_GRANT#',
        'SCIENTIFIC_OBSERVER_GRANT#', 'SCIENTIFIC_LAUNCH_GRANT#', 'SCIENTIFIC_UPSTREAM_RUNTIME#']
        .map(prefix => prefix + campaign));
    assert.deepEqual(actual, [...old, ...extension], 'operator v7 read scope drift');
    row.Condition['ForAllValues:StringEquals']['dynamodb:LeadingKeys'] = old;
  }
  if (name === 'AdaptiveRhoPlatformCampaignRenewalPublication') {
    const settingsPath = join(root, 'artifacts/research-fast-path/20261009-simplified-path',
      'step3-iam-before-after-978cb55e-a18f-42a6-be40-b22e48560469',
      'settings-publications.redacted.json');
    const settingsBytes = readFileSync(settingsPath);
    assert.equal('sha256:' + createHash('sha256').update(settingsBytes).digest('hex'),
      'sha256:fd130ddeff213b8a18df41a4fcbcbcdc7e9ffb96e1773c50052e8842c3389e7f');
    const settings = JSON.parse(settingsBytes.toString('utf8'));
    assert.equal(comparison.Statement.length, historical[name].document.Statement.length + 1);
    const added = comparison.Statement.at(-1);
    assert.deepEqual(added, { Sid: 'ReadExactHistoricalSettingsVersionsForResearchFastPath',
      Effect: 'Allow', Action: 's3:GetObjectVersion',
      Resource: settings.map((row: any) => `arn:aws:s3:::${row.sourceBucket.replace('<ACCOUNT_ID>', account)}/${row.sourceKey}`),
      Condition: { StringEquals: { 'aws:RequestedRegion': 'us-east-1' } } },
    'publication v6 exact read scope drift');
    comparison.Statement.pop();
  }
  assert.deepEqual(JSON.parse(redact(comparison)), historical[name].document, `${name} document drift`);
  policies[name] = live;
  versionInventory[name] = { defaultVersion: meta.DefaultVersionId,
    versions: listed.map((v: any) => v.VersionId), oldestNonDefault: oldest.VersionId };
}
const sourceRoot = join(root, 'artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03');
const settings = ['generation', 'evaluation', 'training', 'selection', 'execution-0', 'execution-1', 'reduction']
  .map(file => ({ stage: file.startsWith('execution-') ? 'execution' : file, file: file + '.json',
    body: readFileSync(join(sourceRoot, 'settings', file + '.json')) }));
const built = buildNewCampaignIamStageOne({ accountId: account!, policies,
  launchPlanBytes: readFileSync(join(root, 'artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json')),
  oldScopeBytes: readFileSync(join(sourceRoot, 'package/validator-scope.json')),
  expectedOldScopeHash: 'sha256:5b8ce19c247baef5b6b6b5dcdcc1b1a9043974178002af96a65a6d76ad689225',
  oldSettings: settings as any });
const directory = join(root, 'artifacts/research-fast-path/20261009-simplified-path',
  'step3-iam-before-after-' + randomUUID());
mkdirSync(directory);
const sha = (bytes: Buffer) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const hashes: Record<string, { before: string; after: string; afterNonWhitespaceChars: number }> = {};
for (const name of names) {
  const pair = built.policies[name];
  const before = Buffer.from(JSON.stringify(JSON.parse(redact(pair.before)), null, 2) + '\n');
  const after = Buffer.from(JSON.stringify(JSON.parse(redact(pair.after)), null, 2) + '\n');
  writeFileSync(join(directory, `${name}.before.redacted.json`), before, { flag: 'wx' });
  writeFileSync(join(directory, `${name}.after.redacted.json`), after, { flag: 'wx' });
  hashes[name] = { before: sha(before), after: sha(after),
    afterNonWhitespaceChars: JSON.stringify(pair.after).replace(/\s/g, '').length };
}
const settingsBytes = Buffer.from(JSON.stringify(JSON.parse(redact(built.settings)), null, 2) + '\n');
writeFileSync(join(directory, 'settings-publications.redacted.json'), settingsBytes, { flag: 'wx' });
const index = { schemaVersion: 'research-fast-path.step3-iam-review.1', account: '<ACCOUNT_ID>',
  profile: 'adaptive-rho-deploy', principal: 'AdaptiveRhoPlatformDeploymentRole',
  campaign: nextTechnicalE2eCampaign, researchCampaign: nextResearchCampaign,
  sourceEvidence: relative(root, sourcePath).replaceAll('\\', '/'), versionInventory, hashes,
  settingsCount: built.settings.length, settingsHash: sha(settingsBytes),
  newValidatorScopeHash: built.newValidatorScopeHash,
  executionAuthorized: false, awsWrites: 0 };
const indexBytes = Buffer.from(JSON.stringify(index, null, 2) + '\n');
writeFileSync(join(directory, 'index.json'), indexBytes, { flag: 'wx' });
console.log(JSON.stringify({ directory: relative(root, directory).replaceAll('\\', '/'),
  indexHash: sha(indexBytes), versionInventory, hashes, awsWrites: 0 }));
