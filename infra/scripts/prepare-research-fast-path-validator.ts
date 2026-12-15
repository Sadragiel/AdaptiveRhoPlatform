/** LOCAL ONLY. Freeze one validator scope overlay for the copied campaign settings. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
import {parseLaunchPlanV2} from '../lib/scientific-launch-plan-v2.js';
import {prepareNamedScientificCampaignRenewalV2} from '../lib/scientific-campaign-renewal-v2.js';
import {nextTechnicalE2eCampaign} from '../lib/technical-e2e-new-campaign-iam.js';

assert.equal(process.argv.length, 2, 'no arguments accepted');
const root = resolve(__dirname, '../..');
const source = join(root, 'artifacts/step14b/adaptive-upstream-validator-038c3b2af57a44cfba10b6fb83fd9d03');
const oldManifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
const oldScope = readFileSync(join(source, 'package/validator-scope.json'));
assert.equal(contentHash(oldScope), oldManifest.scopeHash);
assert.equal(oldManifest.campaign, 'v2-adaptive-acceptance-20260917');
const oldPlan = parseLaunchPlanV2(readFileSync(join(root,
  'artifacts/pre-pilot/adaptive-acceptance-release-v1/launch-plan.json')));
const rows = ['generation.json', 'evaluation.json', 'training.json', 'selection.json',
  'execution-0.json', 'execution-1.json', 'reduction.json'].map(file => ({
    stage: (file.startsWith('execution-') ? 'execution' : file.slice(0, -5)) as
      'generation'|'evaluation'|'training'|'selection'|'execution'|'reduction',
    file, body: readFileSync(join(source, 'settings', file)),
  }));
const prepared = prepareNamedScientificCampaignRenewalV2(oldScope, oldManifest.scopeHash,
  oldPlan, rows, nextTechnicalE2eCampaign);
assert.equal(prepared.scopeHash,
  'sha256:5a8a3a01529718126b7dc3e13d7a9f046a24b304f7c0077baa4f41a64706e764');
assert.equal(prepared.settings.length, 7);
const id = randomUUID().replaceAll('-', '');
const directory = join(root, 'artifacts/step14b/adaptive-upstream-validator-' + id);
mkdirSync(directory); mkdirSync(join(directory, 'package')); mkdirSync(join(directory, 'settings'));
const save = (name: string, bytes: string|Uint8Array) =>
  writeFileSync(join(directory, name), bytes, {flag: 'wx'});
save('package/validator-scope.json', prepared.scopeBytes);
save('package/Dockerfile',
  `FROM adaptive-rho-validator:adaptive-upstream-base@${oldManifest.baseDigest}\n` +
  'COPY validator-scope.json /app/validator-scope.json\n');
for (const setting of prepared.settings) save('settings/' + setting.file, setting.body);
const manifest = {schemaVersion: '14B.adaptive-upstream-validator-package.1',
  campaign: nextTechnicalE2eCampaign, configurationHash: prepared.configurationHash,
  scopeHash: prepared.scopeHash, sourceScopeHash: oldManifest.scopeHash,
  baseDigest: oldManifest.baseDigest,
  localTag: 'adaptive-rho-validator:research-fast-path-' + id,
  imageTag: 'research-fast-path-validator-' + id,
  settings: prepared.settings.map(setting => ({stage: setting.stage,
    file: 'settings/' + setting.file, key: setting.key,
    sha256: setting.sha256, bytes: setting.bytes})),
  sourcePackageHash: contentHash(readFileSync(join(source, 'manifest.json'))),
  awsCalls: 0, published: false, deployable: false, launchAuthorized: false};
save('manifest.json', JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({directory, scopeHash: prepared.scopeHash,
  imageTag: manifest.imageTag, settingsCount: prepared.settings.length}));
