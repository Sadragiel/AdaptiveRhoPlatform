// Test-only preload, never imported by production. Refuse every execute,
// monitor, inspect or mixed mode BEFORE loading a CLI or changing its clock.
import assert from 'node:assert/strict';
import {basename} from 'node:path';
const allowed=['run-delivery-approved.ts',...['diagnostic','fault','home','interruption','ready','signal'].map(n=>`run-${n}-step14b-smoke.ts`)];
assert.equal(process.argv.length,3);assert.equal(process.argv[2],'--dry-run');assert(allowed.includes(basename(process.argv[1])));
const mode=new URL(import.meta.url).searchParams.get('mode');assert(['historical','expired'].includes(mode));
const frozen=Date.parse(mode==='historical'?'2026-09-16T12:00:00Z':'2026-09-17T00:00:00Z');
Date.now=()=>frozen;
