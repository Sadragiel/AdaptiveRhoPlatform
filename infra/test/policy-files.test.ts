import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

test('AWS policy drafts are parseable, account agnostic, and action bounded', () => {
  const root = join(__dirname, '..', 'policies');
  const files = readdirSync(root).filter(file => file.endsWith('.json')).sort();
  assert.equal(files.length, 5);
  for (const file of files) {
    const raw = readFileSync(join(root, file), 'utf8');
    assert.doesNotMatch(raw, /(?<!\d)\d{12}(?!\d)/, `${file} contains an account ID`);
    assert.doesNotMatch(raw, /\$\{/, `${file} contains a legacy-parser-sensitive policy variable`);
    const policy = JSON.parse(raw) as { Version?: string; Statement?: Array<{ Action?: string | string[] }> };
    assert.equal(policy.Version, '2012-10-17');
    assert.ok(policy.Statement?.length, `${file} has no statements`);
    for (const statement of policy.Statement ?? []) {
      const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
      for (const action of actions) {
        assert.ok(action && !action.includes('*'), `${file} contains wildcard action ${action}`);
      }
    }
  }
});
