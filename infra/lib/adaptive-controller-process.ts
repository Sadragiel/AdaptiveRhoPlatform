import {spawn} from 'node:child_process';
import {readFile, readdir} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {contentHash} from './cloud-worker-contract.js';

export interface AdaptiveControllerProcess {
  dotnet: string; dll: string; cwd: string; timeoutMs: number;
  /** All DLL/deps/runtimeconfig files, not just the small CLI entry assembly. */
  pins: Readonly<Record<string, string>>;
}
export type AdaptiveProcessor = (input: string, signal: AbortSignal) => Promise<string>;

/** Stateless actual C# policy, no shell, no inherited AWS credentials, bounded I/O/time. */
export function adaptiveControllerProcess(config: AdaptiveControllerProcess): AdaptiveProcessor {
  config = {...config, pins: {...config.pins}};
  if (![config.dotnet, config.dll, config.cwd].every(isAbsolute) || !Number.isSafeInteger(config.timeoutMs)
    || config.timeoutMs < 1 || config.timeoutMs > 30000 || basename(config.dll) !== 'AdaptiveRho.Cli.dll')
    throw Error('invalid adaptive controller process');
  const runtimeFile = (n: string) => n.endsWith('.dll') || n.endsWith('.deps.json') || n.endsWith('.runtimeconfig.json');
  const names = Object.keys(config.pins).sort();
  if (!names.includes('AdaptiveRho.Cli.dll') || !names.includes('AdaptiveRho.Parallel.dll') ||
    !names.includes('AdaptiveRho.Cli.deps.json') || !names.includes('AdaptiveRho.Cli.runtimeconfig.json') ||
    names.some(n => basename(n) !== n || !runtimeFile(n) || !/^sha256:[a-f0-9]{64}$/.test(config.pins[n])))
    throw Error('incomplete controller runtime pins');
  return async (input, signal) => {
    signal.throwIfAborted();
    if (typeof input !== 'string' || Buffer.byteLength(input) > 1048576) throw Error('controller input too large');
    const files = (await readdir(dirname(config.dll))).filter(runtimeFile).sort();
    if (JSON.stringify(names) !== JSON.stringify(files)) throw Error('controller runtime inventory changed');
    for (const name of names)
      if (contentHash(await readFile(join(dirname(config.dll), name))) !== config.pins[name]) throw Error('controller runtime pin mismatch');
    signal.throwIfAborted();
    return new Promise<string>((resolve, reject) => {
      const env: NodeJS.ProcessEnv = {DOTNET_NOLOGO:'1', DOTNET_CLI_TELEMETRY_OPTOUT:'1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE:'1'};
      for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'PATH', 'DOTNET_ROOT'])
        if (process.env[key]) env[key] = process.env[key];
      const child = spawn(config.dotnet, [config.dll, 'adaptive-session'], {cwd:config.cwd, env,
        shell:false, windowsHide:true, stdio:['pipe','pipe','pipe']});
      const chunks: Buffer[] = []; let bytes = 0, stderrBytes = 0, failure: Error | undefined;
      const abort = (reason: string) => { failure ??= Error(reason); child.kill('SIGKILL'); };
      const cancelled = () => abort('adaptive controller cancelled');
      const timer = setTimeout(() => abort('adaptive controller timeout'), config.timeoutMs);
      signal.addEventListener('abort', cancelled, {once:true});
      if (signal.aborted) cancelled();
      child.stdout.on('data', (b: Buffer) => {bytes += b.length; if (bytes > 1048576) abort('adaptive controller output limit'); else chunks.push(b);});
      child.stderr.on('data', (b: Buffer) => {stderrBytes += b.length; if (stderrBytes > 65536) abort('adaptive controller error limit');});
      child.on('error', () => {failure ??= Error('adaptive controller spawn failed');});
      child.stdin.on('error', () => {failure ??= Error('adaptive controller input rejected');});
      child.on('close', code => {
        clearTimeout(timer); signal.removeEventListener('abort', cancelled);
        if (failure || code !== 0) reject(failure ?? Error('adaptive controller rejected request'));
        else resolve(Buffer.concat(chunks).toString('utf8').trimEnd());
      });
      child.stdin.end(input);
    });
  };
}
