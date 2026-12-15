import { App } from 'aws-cdk-lib';
import { ExecutionPlaneStack } from '../lib/execution-plane-stack.js';
import { resolve } from 'node:path';
const app = new App({ outdir: resolve(process.argv[2] ?? '../artifacts/step14a/execution-synth') });
if (process.argv.slice(3).some(arg => arg !== '--scientific-watchdog-v2')) throw new Error('unsupported synth option');
new ExecutionPlaneStack(app, 'AdaptiveRhoPlatform-dev-ExecutionPlane', { env: { region: 'us-east-1' },
  scientificWatchdogV2: process.argv.includes('--scientific-watchdog-v2') });
app.synth();
console.log('OFFLINE_EXECUTION_SYNTH_COMPLETE');
