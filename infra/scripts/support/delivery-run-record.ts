import assert from 'node:assert/strict';
import { lstat, open, readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { DeliveryProbePlan, probePlanHash } from '../../lib/delivery-probe.js';
export interface DeliveryRunRecord {
  schema_version: '14B.delivery-run.1'; experiment_id: string; packet_sha256: string; plan_hash: string;
  created_at: number; deadline: number; month: string;
  reserved_micro_usd: number; expected_monthly_reserved_micro_usd: number;
}
/** Persist BEFORE submission; a record is intent, never proof of accepted AWS work.
 * No account IDs, credentials, callback tokens, overwrite or reset operation.
 */
export class DeliveryRunJournal {
  readonly path: string;
  constructor(private readonly directory: string, private readonly plan: DeliveryProbePlan,
    private readonly packetHash: string, private readonly reservation: number) {
    assert.ok(isAbsolute(directory)); probePlanHash(plan); assert.match(packetHash,/^sha256:[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(reservation) && reservation > 0 && reservation <= 1000000);
    this.path=join(directory,`${plan.experimentId}.run-intent.json`);
  }
  private async guard() { const s=await lstat(this.directory);assert.ok(s.isDirectory()&&!s.isSymbolicLink()); }
  private validate(r: DeliveryRunRecord) {
    assert.deepEqual(Object.keys(r).sort(), ['created_at','deadline','expected_monthly_reserved_micro_usd','experiment_id',
      'month','packet_sha256','plan_hash','reserved_micro_usd','schema_version']);
    assert.equal(r.schema_version,'14B.delivery-run.1');assert.equal(r.experiment_id,this.plan.experimentId);
    assert.equal(r.packet_sha256,this.packetHash);assert.equal(r.plan_hash,probePlanHash(this.plan));
    assert.ok(Number.isSafeInteger(r.created_at)&&r.created_at>0);assert.equal(r.deadline,r.created_at+900);
    assert.ok(r.deadline<=this.plan.expiresAt);assert.equal(r.month,new Date(r.created_at*1000).toISOString().slice(0,7));
    assert.equal(r.month,new Date(r.deadline*1000).toISOString().slice(0,7));
    assert.equal(r.reserved_micro_usd,this.reservation);
    assert.ok(Number.isSafeInteger(r.expected_monthly_reserved_micro_usd)
      &&r.expected_monthly_reserved_micro_usd>=this.reservation&&r.expected_monthly_reserved_micro_usd<=4000000);
  }
  async createBeforeSubmission(now: number, priorMonthlyReserved: number): Promise<DeliveryRunRecord> {
    await this.guard(); assert.ok(Number.isSafeInteger(priorMonthlyReserved)&&priorMonthlyReserved>=0);
    assert.ok(this.plan.expiresAt-now<=3600);
    const r:DeliveryRunRecord={schema_version:'14B.delivery-run.1',experiment_id:this.plan.experimentId,
      packet_sha256:this.packetHash,plan_hash:probePlanHash(this.plan),created_at:now,deadline:now+900,
      month:new Date(now*1000).toISOString().slice(0,7),reserved_micro_usd:this.reservation,
      expected_monthly_reserved_micro_usd:priorMonthlyReserved+this.reservation};
    this.validate(r);const f=await open(this.path,'wx',0o600);
    try{await f.writeFile(JSON.stringify(r));await f.sync();}finally{await f.close();}return r;
  }
  async read():Promise<DeliveryRunRecord>{
    await this.guard();const s=await lstat(this.path);assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.size<=2048);
    const r=JSON.parse(await readFile(this.path,'utf8'));this.validate(r);return r;
  }
}
