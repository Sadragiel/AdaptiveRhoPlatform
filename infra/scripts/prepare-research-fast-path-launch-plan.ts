/** LOCAL ONLY. Bind the seven completed settings versions without AWS calls. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {materializeNextLaunchPlanAfterSettings,
  nextTechnicalE2eCampaign} from '../lib/technical-e2e-new-campaign-iam.js';

assert.equal(process.argv.length, 2, 'no arguments accepted');
const root = resolve(__dirname, '../..');
const parent = join(root, 'artifacts/research-fast-path/20261009-simplified-path');
const mapPath = join(parent,
  'step3-iam-before-after-e57a8e6e-f7f2-4c6b-9207-4d4aefa62f6f',
  'settings-publications.redacted.json');
const receiptsDir = join(parent, 'step4-settings-publication-20261010');
const out = join(parent, 'step4-launch-plan-20261010');
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const mapBytes = readFileSync(mapPath);
assert.equal(digest(mapBytes),
  'sha256:fd130ddeff213b8a18df41a4fcbcbcdc7e9ffb96e1773c50052e8842c3389e7f');
const settings = JSON.parse(mapBytes.toString('utf8'));
assert.equal(settings.length, 7);
const receipts = settings.map((setting: any) => {
  const operation = 'settings-' + setting.file.replace(/\.json$/, '').replace(/[^a-z0-9-]/g, '-');
  const ack = JSON.parse(readFileSync(join(receiptsDir, operation + '.s3-ack.json'), 'utf8'));
  const readback = JSON.parse(readFileSync(join(receiptsDir, operation + '.readback.json'), 'utf8'));
  assert.equal(ack.schema, 'research-fast-path-settings-ack.1');
  assert.equal(ack.campaign, nextTechnicalE2eCampaign);
  assert.equal(ack.file, setting.file);
  assert.equal(ack.targetKey, setting.targetKey);
  assert.equal(ack.targetSha256, setting.targetSha256);
  assert(typeof ack.versionId === 'string' && ack.versionId.length > 0);
  assert.equal(readback.confirmed, true);
  assert.equal(readback.target, setting.targetKey);
  assert.equal(readback.observedHash, setting.targetSha256);
  return {key: setting.targetKey, version_id: ack.versionId,
    sha256: setting.targetSha256, bytes: setting.targetBytes};
});
const previous = readFileSync(join(root, 'artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json'));
const plan = materializeNextLaunchPlanAfterSettings(previous, settings, receipts);
const bytes = Buffer.from(JSON.stringify(plan));
const hash = digest(bytes);
const key = `scientific-v2/launch-plans/${nextTechnicalE2eCampaign}/${hash.slice(7)}.json`;
const account = plan.account;
assert.match(account, /^\d{12}$/);
const redacted = JSON.stringify(plan).replaceAll(account, '<ACCOUNT_ID>');
assert(!redacted.includes(account), 'account ID remains in local artifact');
const evidence = {schemaVersion: 'research-fast-path.step4-launch-plan-preparation.1',
  campaign: nextTechnicalE2eCampaign, key, sha256: hash, bytes: bytes.length,
  settings: receipts, settingsMappingSha256: digest(mapBytes),
  previousPlanSha256: digest(previous), awsCalls: 0, awsWrites: 0, published: false};
mkdirSync(out, {recursive: false});
writeFileSync(join(out, 'launch-plan.redacted.json'), redacted, {flag: 'wx'});
writeFileSync(join(out, 'preparation.json'), JSON.stringify(evidence, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify(evidence, null, 2));
