import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const forbiddenTypes = new Set([
  'AWS::EC2::Instance', 'AWS::EC2::NatGateway', 'AWS::ECS::Service',
  'AWS::ElasticLoadBalancingV2::LoadBalancer', 'AWS::RDS::DBInstance'
]);
const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const account = /(?<!\d)\d{12}(?!\d)/g;

for (const file of process.argv.slice(2)) {
  const raw = readFileSync(file, 'utf8');
  const template = JSON.parse(raw) as {
    Parameters?: Record<string, unknown>;
    Resources?: Record<string, { Type?: string; Properties?: Record<string, unknown> }>;
  };
  const resources = Object.values(template.Resources ?? {});
  if (email.test(raw)) throw new Error(`${file}: plaintext email found`);
  for (const match of raw.match(account) ?? []) {
    if (match !== '000000000000') throw new Error(`${file}: non-placeholder account ID found`);
  }
  for (const resource of resources) {
    if (resource.Type && forbiddenTypes.has(resource.Type)) throw new Error(`${file}: forbidden ${resource.Type}`);
    if (resource.Type !== 'AWS::IAM::Policy') continue;
    const document = resource.Properties?.PolicyDocument as { Statement?: Array<{ Action?: string | string[] }> } | undefined;
    for (const statement of document?.Statement ?? []) {
      const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
      for (const action of actions) {
        if (!action || action.includes('*')) throw new Error(`${file}: wildcard IAM action ${action}`);
      }
    }
  }
  const counts = Object.fromEntries([...new Set(resources.map(item => item.Type ?? 'UNKNOWN'))].sort()
    .map(type => [type, resources.filter(item => item.Type === type).length]));
  console.log(JSON.stringify({ file, sha256: createHash('sha256').update(raw).digest('hex'),
    parameters: Object.keys(template.Parameters ?? {}).sort(), resources: counts }));
}

if (process.argv.length < 3) throw new Error('usage: npm run review -- <template.json> [...]');
