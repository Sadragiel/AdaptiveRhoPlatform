import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { runtimeConfigFromOutputs } from '../lib/runtime-config.js';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('usage: npm run export-config -- <cdk-outputs.json> <runtime-config.json>');
const config = runtimeConfigFromOutputs(JSON.parse(readFileSync(resolve(input), 'utf8')));
const target = resolve(output);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
console.log(target);
