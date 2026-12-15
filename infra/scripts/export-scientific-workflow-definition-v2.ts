import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { scientificWorkflowDefinitionV2 } from '../lib/scientific-workflow-definition-v2.js';
import { scientificStagesV2, ScientificStageV2 } from '../lib/scientific-work-contract-v2.js';
// Synthetic resource identifiers only: service validation does not deploy them.
const queues = Object.fromEntries(scientificStagesV2.map(s => [s,
  `https://sqs.us-east-1.amazonaws.com/000000000000/adaptive-rho-dev-scientific-v2-${s}`])) as Record<ScientificStageV2, string>;
const root = resolve(__dirname, '../../artifacts/step14b'); mkdirSync(root, { recursive: true });
const directory = mkdtempSync(join(root, 'workflow-definition-'));
const file = join(directory, 'definition.json');
writeFileSync(file, JSON.stringify(scientificWorkflowDefinitionV2(queues,
  'arn:aws:lambda:us-east-1:000000000000:function:adaptive-rho-dev-scientific-v2-gate'), null, 2), { flag: 'wx' });
console.log(file);
