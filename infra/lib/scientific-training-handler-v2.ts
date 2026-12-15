import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { contentHash } from './cloud-worker-contract.js';
import { runBoundedProcess } from './scientific-worker.js';

/** Host-owned immutable image paths only. Never populate these from queue input. */
export interface TrainingRuntimeV2 { python: string; pythonSource: string; timeoutMilliseconds: number }
export interface GenerationRuntimeV2 extends TrainingRuntimeV2 { dotnet: string; generatorDll: string; generatorDllSha256: string }
const launcher = `import os,sys
os.environ.update(OMP_NUM_THREADS='1',MKL_NUM_THREADS='1',OPENBLAS_NUM_THREADS='1',CUDA_VISIBLE_DEVICES='')
sys.path.insert(0,sys.argv[1])
from pathlib import Path
from adaptive_rho.scientific_training_worker_v2 import run
run(Path(sys.argv[2]),Path(sys.argv[3]))`;

/** Returns a local inventory, NOT accepted/published stage references. Python performs
 * semantic model validation; host independently binds receipt, settings and bytes.
 * Compose as bootstrapScientificWorkerV2's execute callback to obtain campaign control. */
export function scientificTrainingHandlerV2(runtime: TrainingRuntimeV2, experiment: string) {
  return scientificPythonHandlerV2(runtime, experiment, 'training');
}
export function scientificSelectionHandlerV2(runtime: TrainingRuntimeV2, experiment: string) {
  return scientificPythonHandlerV2(runtime, experiment, 'selection');
}
export function scientificEvaluationHandlerV2(runtime: TrainingRuntimeV2, experiment: string) {
  return scientificPythonHandlerV2(runtime, experiment, 'evaluation');
}
export function scientificReductionHandlerV2(runtime: TrainingRuntimeV2, experiment: string) {
  return scientificPythonHandlerV2(runtime, experiment, 'reduction');
}
export function scientificGenerationHandlerV2(runtime: GenerationRuntimeV2, experiment: string) {
  if (![runtime.dotnet, runtime.generatorDll].every(isAbsolute) || !/^sha256:[a-f0-9]{64}$/.test(runtime.generatorDllSha256))
    throw new Error('invalid generation runtime');
  return scientificPythonHandlerV2(runtime, experiment, 'generation');
}
function scientificPythonHandlerV2(runtime: TrainingRuntimeV2 & Partial<GenerationRuntimeV2>, experiment: string, stage: 'training' | 'selection' | 'evaluation' | 'generation' | 'reduction') {
  const r = { ...runtime };
  if (![r.python, r.pythonSource].every(isAbsolute) || !Number.isSafeInteger(r.timeoutMilliseconds)
    || r.timeoutMilliseconds < 1 || r.timeoutMilliseconds > 600000
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(experiment)) throw new Error('invalid training runtime');
  return async (workspace: string, signal: AbortSignal, configurationPath: string) => {
    signal.throwIfAborted();
    const root = await realpath(workspace);
    if (!isAbsolute(configurationPath) || (await lstat(configurationPath)).isSymbolicLink()) throw new Error('invalid settings path');
    const config = await readFile(configurationPath);
    if (config.length > 262144 || JSON.parse(config.toString('utf8')).experiment_id !== experiment)
      throw new Error('training experiment mismatch');
    if (stage === 'generation') {
      if (contentHash(await readFile(r.generatorDll!)) !== r.generatorDllSha256) throw new Error('generator code hash mismatch');
      await runBoundedProcess({ executable: r.dotnet!, args: [r.generatorDll!, 'generate-worker', configurationPath, '--workspace', root],
        cwd: root, timeoutMilliseconds: r.timeoutMilliseconds, signal });
    }
    const code = launcher.replace('scientific_training_worker_v2', `scientific_${stage}_worker_v2`);
    await runBoundedProcess({ executable: r.python, args: ['-I', '-c', code, r.pythonSource, root, configurationPath],
      cwd: root, timeoutMilliseconds: r.timeoutMilliseconds, signal });
    signal.throwIfAborted();
    if (contentHash(await readFile(configurationPath)) !== contentHash(config)) throw new Error('training settings changed');
    const output = join(root, 'artifacts', stage);
    const files: { path: string; bytes: number; sha256: string }[] = [];
    let total = 0;
    async function collect(directory: string, prefix = ''): Promise<void> {
      const stat = await lstat(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('invalid training directory');
      for (const name of (await readdir(directory)).sort()) {
        signal.throwIfAborted();
        if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name) || name.endsWith('.')) throw new Error('invalid output name');
        const path = join(directory, name), info = await lstat(path), relative = prefix + name;
        if (info.isSymbolicLink()) throw new Error('symlink in training output');
        if (info.isDirectory()) { await collect(path, relative + '/'); continue; }
        if (!info.isFile() || files.length >= 4096 || (total += info.size) > 100000000) throw new Error('training output exceeds bound');
        const bytes = await readFile(path);
        if (bytes.length !== info.size) throw new Error('training output changed');
        files.push({ path: relative, bytes: bytes.length, sha256: contentHash(bytes) });
      }
    }
    await collect(output);
    const receiptName = `v2-${stage}-lineage.json`;
    for (const name of stage === 'reduction' ? ['result.json', receiptName] : stage === 'training' ? ['manifest.json', 'accepted-model.onnx', 'dataset-metadata.json', receiptName]
      : stage === 'selection' ? ['manifest.json', 'v2-held-out.json', receiptName] : ['manifest.json', receiptName])
      if (!files.some(f => f.path === name)) throw new Error('missing training output');
    const receiptBytes = await readFile(join(output, receiptName));
    if (contentHash(receiptBytes) !== files.find(f => f.path === receiptName)!.sha256) throw new Error('receipt changed');
    const receipt = JSON.parse(receiptBytes.toString('utf8'));
    const modelHash = stage === 'evaluation' || stage === 'generation' || stage === 'reduction' ? undefined : stage === 'training' ? files.find(f => f.path === 'accepted-model.onnx')!.sha256
      : contentHash(await readFile(join(root, 'artifacts', 'training', 'accepted-model.onnx')));
    if (receipt.schema_version !== '2.0.0' || receipt.stage !== stage || receipt.experiment_id !== experiment
      || receipt.settings_sha256 !== contentHash(config)
      || (stage === 'reduction' ? receipt.solver_equation_verified !== true || receipt.result_sha256 !== files.find(f => f.path === 'result.json')!.sha256
        : stage === 'generation' ? receipt.candidate_rows !== 40 || receipt.manifest_sha256 !== files.find(f => f.path === 'manifest.json')!.sha256
        : stage === 'evaluation' ? !Number.isInteger(receipt.label_rows) || receipt.label_rows < 1 || receipt.label_rows > 40
        || receipt.manifest_sha256 !== files.find(f => f.path === 'manifest.json')!.sha256
        : stage === 'training' ? receipt.validation?.seeds !== 3 : receipt.validation?.policy_outputs !== 6)
      || ((stage === 'training' || stage === 'selection') && receipt.model_sha256 !== modelHash))
      throw new Error('training receipt mismatch');
    signal.throwIfAborted();
    return Object.freeze({ directory: output, files: Object.freeze(files.map(f => Object.freeze(f))), receipt });
  };
}
