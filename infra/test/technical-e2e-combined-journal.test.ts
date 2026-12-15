import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {TechnicalE2eCombinedFileJournal} from '../scripts/support/technical-e2e-combined-journal.js';

const hash='sha256:'+'a'.repeat(64),evidence='sha256:'+'b'.repeat(64);
test('combined file journal is append-only and preserves evidence',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'technical-e2e-journal-')),journal=new TechnicalE2eCombinedFileJournal(directory,hash);
 assert.equal(await journal.status('freshness-installation'),'absent');await journal.claim('freshness-installation',10);
 assert.equal(await journal.status('freshness-installation'),'pending');await journal.acknowledge('freshness-installation',11,evidence);
 assert.equal(await journal.status('freshness-installation'),'verified');assert.equal(await journal.evidence('freshness-installation'),evidence);
 await assert.rejects(()=>journal.claim('freshness-installation',12));
 assert.equal(JSON.parse(readFileSync(join(directory,'freshness-installation.ack.json'),'utf8')).evidenceHash,evidence);
});

test('combined file journal rejects gaps and corrupt records',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'technical-e2e-journal-')),journal=new TechnicalE2eCombinedFileJournal(directory,hash);
 await assert.rejects(()=>journal.claim('routing-renewal',10));
 writeFileSync(join(directory,'freshness-installation.intent.json'),'{}\n');
 await assert.rejects(()=>journal.status('freshness-installation'));
});
