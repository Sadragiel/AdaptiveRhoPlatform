import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {buildSync} from 'esbuild';
import {upstreamFixture} from './fixtures/scientific-upstream.js';

test('the actual controller Lambda entrypoint bundles pilot command validation and loads with its registered profile', async () => {
  const entry=resolve(__dirname,'../lambda/scientific-upstream-controller-v2.ts');
  const directory=mkdtempSync(join(tmpdir(),'scientific-controller-pilot-bundle-'));
  const output=join(directory,'index.cjs');
  buildSync({entryPoints:[entry],outfile:output,bundle:true,platform:'node',target:'node22',format:'cjs',legalComments:'none'});
  const bundle=readFileSync(output,'utf8');
  assert(bundle.includes('pilot-python-v1'));
  assert(bundle.includes('pilot-execution-v1'));
  const fixture=upstreamFixture('controller');
  const oldProfile=process.env.SCIENTIFIC_UPSTREAM_PROFILE;
  const oldHash=process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH;
  try {
    process.env.SCIENTIFIC_UPSTREAM_PROFILE=fixture.profileRaw;
    process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH=fixture.profileHash;
    const mod=createRequire(__filename)(output);
    assert.equal(typeof mod.handler,'function');
    await assert.rejects(mod.handler({},fixture.context),/scientific upstream binding unconfirmed/);
  } finally {
    if(oldProfile===undefined)delete process.env.SCIENTIFIC_UPSTREAM_PROFILE;
    else process.env.SCIENTIFIC_UPSTREAM_PROFILE=oldProfile;
    if(oldHash===undefined)delete process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH;
    else process.env.SCIENTIFIC_UPSTREAM_PROFILE_HASH=oldHash;
  }
});
