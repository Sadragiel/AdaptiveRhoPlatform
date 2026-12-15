/** Read-only AWS simulator matrix. Never creates/attaches roles or starts tasks. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { scientificWorkerIamV2 } from '../lib/scientific-worker-iam-v2.js';
import { scientificWorkKeyV2 } from '../lib/scientific-work-contract-v2.js';
import { contentHash } from '../lib/cloud-worker-contract.js';

function main() {
  const aws = 'C:/Program Files/Amazon/AWSCLIV2/aws.exe';
  const call = (args: string[]) => JSON.parse(execFileSync(aws, [...args, '--profile', 'adaptive-rho-deploy',
    '--region', 'us-east-1', '--output', 'json', '--no-cli-pager'],
    { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
  const identity = call(['sts', 'get-caller-identity']);
  assert.match(identity.Arn, /:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
  const id = 'v2-iam-review', hash = 'sha256:' + 'a'.repeat(64), stage = 'training';
  const policy = scientificWorkerIamV2(identity.Account, id, hash, stage).PolicyDocument;
  const table = `arn:aws:dynamodb:us-east-1:${identity.Account}:table/adaptive-rho-dev-control-metadata`;
  const bucket = `arn:aws:s3:::adaptive-rho-dev-artifacts-${identity.Account}-us-east-1`;
  const own = `${bucket}/${scientificWorkKeyV2(id, hash, stage)}`;
  const ancestor = `${bucket}/${scientificWorkKeyV2(id, hash, 'evaluation')}`;
  const claim = `SCIENTIFIC_WORKER_CLAIM#${id}#training`, control = `SCIENTIFIC_CAMPAIGN#${id}`;
  const cases = [
    { name: 'own-claim-write', action: 'dynamodb:PutItem', keys: [claim], allow: true },
    { name: 'control-write-denied', action: 'dynamodb:PutItem', keys: [control], allow: false },
    { name: 'other-stage-denied', action: 'dynamodb:PutItem', keys: [claim.replace('training', 'execution')], allow: false },
    { name: 'other-campaign-denied', action: 'dynamodb:PutItem', keys: [claim.replace(id, 'v2-other')], allow: false },
    { name: 'mixed-partitions-denied', action: 'dynamodb:PutItem', keys: [claim, control], allow: false },
    { name: 'missing-keys-denied', action: 'dynamodb:PutItem', allow: false },
    { name: 'control-read', action: 'dynamodb:GetItem', keys: [control], allow: true },
    { name: 'claim-condition', action: 'dynamodb:ConditionCheckItem', keys: [claim], allow: true },
    { name: 'own-artifact-write', action: 's3:PutObject', resource: `${own}/manifest.json`, allow: true },
    { name: 'ancestor-version-read', action: 's3:GetObjectVersion', resource: `${ancestor}/manifest.json`, allow: true },
    { name: 'ancestor-write-denied', action: 's3:PutObject', resource: `${ancestor}/manifest.json`, allow: false },
    { name: 'settings-write-denied', action: 's3:PutObject', resource: `${own}/settings/${'a'.repeat(64)}`, allow: false },
    { name: 'latest-read-denied', action: 's3:GetObject', resource: `${own}/manifest.json`, allow: false },
    { name: 'other-config-denied', action: 's3:PutObject', resource: `${own.replace('a'.repeat(64), 'b'.repeat(64))}/manifest.json`, allow: false },
    { name: 'other-region-denied', action: 'dynamodb:PutItem', keys: [claim], region: 'eu-central-1', allow: false }
  ];
  const results = [];
  for (const item of cases) {
    const context = [{ ContextKeyName: 'aws:RequestedRegion', ContextKeyValues: [item.region ?? 'us-east-1'], ContextKeyType: 'string' }];
    if (item.keys) context.push({ ContextKeyName: 'dynamodb:LeadingKeys', ContextKeyValues: item.keys, ContextKeyType: 'stringList' });
    const answer = call(['iam', 'simulate-custom-policy', '--cli-input-json', JSON.stringify({
      PolicyInputList: [JSON.stringify(policy)], ActionNames: [item.action], ResourceArns: [item.resource ?? table], ContextEntries: context })]);
    assert.ok(answer.IsTruncated === undefined || answer.IsTruncated === false);
    assert.equal(answer.EvaluationResults.length, 1);
    const decision = answer.EvaluationResults[0].EvalDecision;
    assert.equal(decision, item.allow ? 'allowed' : 'implicitDeny', item.name);
    results.push({ name: item.name, decision }); console.log(`${item.name}: ${decision}`);
  }
  const root = resolve(__dirname, '../../artifacts/step14b', `iam-simulation-${randomUUID()}`);
  mkdirSync(root, { recursive: true });
  writeFileSync(resolve(root, 'verification.json'), JSON.stringify({ checkedAt: new Date().toISOString(),
    normalizedPolicyHash: contentHash(Buffer.from(JSON.stringify(scientificWorkerIamV2('000000000000', id, hash, stage).PolicyDocument))),
    results, awsWrites: 0, note: 'Custom identity-policy simulation only; not deployed role, trust, SCP, boundary or resource-policy validation.' }, null, 2), { flag: 'wx' });
  console.log(`SIMULATION_PASS ${root}`);
}
try { main(); } catch (error: any) {
  console.error(String(error.stderr ?? error.message ?? 'simulation failed').replace(/\d{12}/g, '<ACCOUNT>'));
  process.exitCode = 1;
}
