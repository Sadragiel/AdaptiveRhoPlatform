import { adaptiveRegisteredHostFailureMarker, runInstalledRegisteredAdaptive } from './adaptive-registered-hosts.js';
import { verifyInstalledAdaptiveHost } from './adaptive-host-runtime.js';

async function main() {
  const mode = process.argv[2];
  if (process.argv.length !== 3) throw Error('unexpected watchdog arguments');
  if (mode === '--verify-runtime') {
    process.stdout.write(JSON.stringify(await verifyInstalledAdaptiveHost(AbortSignal.timeout(20_000))));
    return;
  }
  if (mode !== '--lambda-registered-watchdog') throw Error('unexpected watchdog mode');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const bytes of process.stdin as AsyncIterable<Buffer>) {
    total += bytes.length;
    if (total > 32768) throw Error('watchdog envelope too large');
    chunks.push(bytes);
  }
  const packet = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const result = await runInstalledRegisteredAdaptive('watchdog', packet, AbortSignal.timeout(55_000));
  process.stdout.write(JSON.stringify(result));
}

main().catch(error => {
  process.stderr.write(adaptiveRegisteredHostFailureMarker(error) + '\n');
  process.exitCode = 1;
});
