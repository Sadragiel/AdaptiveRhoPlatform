import { open, readFile, lstat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { DeliveryProbePlan, probePlanHash } from '../../lib/delivery-probe.js';

/** Local operator guard, NOT a substitute for the helper's DynamoDB claim.
 * Caller creates a private experiment directory. No overwrite, reset or delete API.
 */
export class DeliveryInvocationIntent {
  readonly path: string;
  private readonly hash: string;
  constructor(private readonly directory: string, private readonly plan: DeliveryProbePlan) {
    if (!isAbsolute(directory)) throw new Error('absolute intent directory required');
    this.hash = probePlanHash(plan);
    this.path = join(directory, `${plan.experimentId}.invoke-intent.json`);
  }
  private async directoryGuard() {
    const stat = await lstat(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('invalid intent directory');
  }
  async exists(): Promise<boolean> {
    await this.directoryGuard();
    try {
      const stat = await lstat(this.path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024) throw new Error('uncertain intent; do not invoke');
      const row = JSON.parse(await readFile(this.path, 'utf8'));
      if (Object.keys(row).sort().join(',') !== 'created_at,experiment_id,plan_hash,schema_version'
        || row.schema_version !== '14B.invoke-intent.1' || row.experiment_id !== this.plan.experimentId
        || row.plan_hash !== this.hash || !Number.isSafeInteger(row.created_at)) throw new Error('uncertain intent; do not invoke');
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
      // Truncated/corrupt/mismatched files mean uncertainty, never permission to retry.
      throw new Error('uncertain intent; do not invoke');
    }
  }
  async claim(now: number): Promise<void> {
    await this.directoryGuard();
    if (!Number.isSafeInteger(now) || now < 0 || now >= this.plan.expiresAt) throw new Error('invalid invocation time');
    const file = await open(this.path, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify({ schema_version: '14B.invoke-intent.1', experiment_id: this.plan.experimentId,
        plan_hash: this.hash, created_at: now }));
      await file.sync(); // Complete persistent write before any network invocation.
    } finally { await file.close(); }
  }
}
