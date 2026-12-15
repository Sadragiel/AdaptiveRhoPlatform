import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe,it} from 'node:test';

describe('research fast-path parent window rebind guard',()=>{
  const source=readFileSync(resolve(__dirname,'../scripts/run-research-fast-path-step5-deployment-stage.ts'),'utf8');

  it('requires an absent target for an unregistered renewal',()=>{
    assert.match(source,/parentWindowRebindRecovery&&unregisteredWindowRenewal[\s\S]*assert\.equal\(target\.Item,undefined,'unregistered window parent rebind requires an absent campaign'\)/);
  });

  it('keeps funded renewal fail-closed on an exact existing campaign',()=>{
    assert.match(source,/else if\(parentWindowRebindRecovery\)[\s\S]*assert\(target\.Item,'funded-window parent rebind requires the exact existing campaign'\)/);
  });
});
