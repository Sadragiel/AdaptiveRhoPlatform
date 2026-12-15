import test from 'node:test';
import assert from 'node:assert/strict';
import {parseAdaptiveHostRuntime} from '../lib/adaptive-host-runtime.js';
import {adaptiveEquationSources} from '../lib/adaptive-equation-process.js';
const pin='sha256:'+'a'.repeat(64);
const fixture=()=>({schemaVersion:'14B.adaptive-host-runtime.1',controllerPins:Object.fromEntries(['AdaptiveRho.Cli.dll','AdaptiveRho.Parallel.dll','AdaptiveRho.Cli.deps.json','AdaptiveRho.Cli.runtimeconfig.json'].map(n=>[n,pin])),
 equationPins:Object.fromEntries(adaptiveEquationSources.map(n=>[n,pin]))});
test('runtime manifest has both complete independently pinned engines',()=>{const x=fixture();assert.deepEqual(parseAdaptiveHostRuntime(JSON.stringify(x)),x);});
for(const [label,mutate]of Object.entries<(s:any)=>void>({version:s=>s.schemaVersion='old',extra:s=>s.credentials={},
 missing:s=>delete s.controllerPins['AdaptiveRho.Parallel.dll'],path:s=>s.controllerPins['../else.dll']=pin,
 malformed:s=>s.controllerPins['AdaptiveRho.Cli.dll']='a',equation:s=>delete s.equationPins[adaptiveEquationSources[0]],
 extraSource:s=>s.equationPins['custom.py']=pin}))test('runtime refuses '+label,()=>{const x=fixture();mutate(x);assert.throws(()=>parseAdaptiveHostRuntime(JSON.stringify(x)));});
