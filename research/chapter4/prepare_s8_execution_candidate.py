"""Build a local S8 execution-plane candidate around the tested package contracts."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import copy2, copytree


def replace(file, before, after):
    text=file.read_text(encoding="utf-8")
    if text.count(before)!=1:
        raise ValueError(f"Source baseline differs for {file.name}: {before[:120]}")
    file.write_text(text.replace(before,after),encoding="utf-8")


def project(repo, candidate, fixed, package):
    infra=repo/"infra"
    candidate.mkdir(parents=True,exist_ok=True)
    for name in ("lib","lambda","bin","scripts","test"):
        copytree(infra/name,candidate/name,dirs_exist_ok=True)
    for name in ("package.json","package-lock.json","tsconfig.json","cdk.json"):
        copy2(infra/name,candidate/name)
    lib=candidate/"lib"
    for name in ("chapter4-main-fixed-bindings.ts","chapter4-fixed-study.ts","medium-calibration-admission.ts","cloud-worker-main.ts"):
        copy2(fixed/"lib"/name,lib/name)
    for file in (package/"lib").glob("chapter4-package-*.ts"):
        copy2(file,lib/file.name)
    copy2(package/"chapter4-package-orchestration.test.ts",candidate/"test")

    path=lib/"execution-envelope.ts"
    replace(path,"import { createHash } from 'node:crypto';",
      """import { createHash } from 'node:crypto';
import type { WorkIdentity } from './cloud-worker-contract.js';
import { knownChapter4Package } from './chapter4-package-contract.js';""")
    replace(path,"export function estimateEnvelope(e: ExecutionEnvelope, rates: RateSnapshot, now: number) {",
      "export function estimateEnvelope(e: ExecutionEnvelope, rates: RateSnapshot, now: number, work?: WorkIdentity) {")
    replace(path,"  integer(e.taskDeadlineSeconds, 1, 600, 'task deadline');",
      """  const packageEnvelope = work && knownChapter4Package(work);
  integer(e.taskDeadlineSeconds, packageEnvelope ? 900 : 1, packageEnvelope ? 900 : 600, 'task deadline');
  if (packageEnvelope && (e.maxTaskStarts !== 2 || e.maxConcurrentTasks !== 2
    || e.stopGraceSeconds !== 20 || e.maximumMicroUsd !== 100_000)) throw new Error('invalid package envelope');""")

    path=lib/"durable-execution.ts"
    replace(path,"import { ExecutionEnvelope, RateSnapshot, estimateEnvelope } from './execution-envelope.js';",
      """import { ExecutionEnvelope, RateSnapshot, estimateEnvelope } from './execution-envelope.js';
import { knownChapter4Package } from './chapter4-package-contract.js';""")
    replace(path,"return estimateEnvelope(admission.envelope, admission.rates, now);",
            "return estimateEnvelope(admission.envelope, admission.rates, now, admission.work);")
    replace(path,"    if (state.envelope_hash !== estimate.envelopeHash || state.cancelled || state.epoch_drain !== undefined",
      """    const packageLaunch = knownChapter4Package(a.work);
    const workHorizon = packageLaunch ? Math.min(a.envelope.taskDeadlineSeconds, a.deadline-now-80) : a.envelope.taskDeadlineSeconds;
    if (workHorizon <= 0 || state.envelope_hash !== estimate.envelopeHash || state.cancelled || state.epoch_drain !== undefined""")
    replace(path,"now + a.envelope.taskDeadlineSeconds + 60 + a.envelope.stopGraceSeconds > a.deadline",
            "now + workHorizon + 60 + a.envelope.stopGraceSeconds > a.deadline")
    replace(path,"{ name: 'ADAPTIVE_RHO_DEADLINE', value: String(Math.min(a.deadline, slot.reserved_at + a.envelope.taskDeadlineSeconds)) },",
      """{ name: 'ADAPTIVE_RHO_DEADLINE', value: String(Math.min(
          a.deadline - (knownChapter4Package(a.work) ? 80 : 0), slot.reserved_at + a.envelope.taskDeadlineSeconds)) },""")
    replace(path,"  async requireHealthyWatchdog(now: number) {",
      """  async packageControlReady(work: WorkIdentity, lane: number, taskArn: string, now: number) {
    if (!knownChapter4Package(work)?.control || (lane !== 0 && lane !== 1)) return false;
    const row = (await this.client.send(new GetCommand({ TableName: tableName, ConsistentRead: true,
      Key: { pk: `EXPERIMENT#${work.experimentId}`, sk: 'FIXED_STUDY_PHASES' } }))).Item;
    if (!row || row.configuration_hash !== work.configurationHash || row[`ready${lane}`] !== taskArn) return false;
    const phase = lane === 1 ? 1 : 2;
    const proof = row.history?.[phase];
    return Boolean(proof?.phase === phase && typeof proof.accepted_at === 'string' && Date.parse(proof.accepted_at) <= now*1000
      && Array.isArray(proof.shards) && proof.shards.some((ref: Record<string,unknown>) => ref?.task_arn === taskArn
        && typeof ref.versionId === 'string' && ref.versionId.length > 0 && ref.versionId !== 'null'));
  }

  async requireHealthyWatchdog(now: number) {""")
    replace(path,"  async confirmStopped(id: string, token: string) {",
      """  async observePackageStopped(id: string, token: string, lane: 0 | 1) {
    const owner = await this.admission.inspect(id), slot = await this.admission.slot(id,token);
    if (!slot.task_arn || slot.partition_index !== lane || !knownChapter4Package(owner.admission.work))
      throw Error('Package stop observation lacks a bound slot');
    const group = owner.admission.clusterArn;
    const read = await this.ecs.send(new DescribeTasksCommand({cluster:group,tasks:[slot.task_arn]}));
    const row = read.tasks?.[0];
    if (read.failures?.length || read.tasks?.length !== 1 || !row || row.taskArn !== slot.task_arn
      || row.clusterArn !== group || row.taskDefinitionArn !== this.config.taskDefinitionArn
      || row.startedBy !== token || !row.startedAt || !Number.isSafeInteger(slot.launch_requested_at))
      throw Error('ECS stop observation does not identify the package task');
    if (row.lastStatus !== 'STOPPED') return;
    const worker = row.containers?.[0];
    if (!row.stoppedAt || !row.stopCode || !worker || worker.imageDigest !== owner.admission.envelope.imageDigest
      || worker.exitCode !== 0) throw Error('Package worker stopped without a valid process readback');
    if (slot.status !== 'STOPPED') await this.admission.releaseStopped(id,token,slot.task_arn,row.stopCode);
    const stopIntent = row.stopCode === 'UserInitiated' ? await this.admission.mediumStopRequested(id,slot.task_arn,true) : false;
    return {arn:slot.task_arn as string,lane,status:'STOPPED' as const,stopCode:row.stopCode,
      startedMs:row.startedAt.getTime(),stoppedMs:row.stoppedAt.getTime(),stopIntent};
  }

  async confirmStopped(id: string, token: string) {""")
    replace(path,"      const runningControl = timelyStart && !forceStop && now * 1000 - started >= MEDIUM_STOP_CONTROL_RUNNING_SECONDS * 1000;",
      """      const packageBinding = a && knownChapter4Package(a.work);
      const packageControl = known && packageBinding?.control && task.lastStatus === 'RUNNING' && Boolean(started)
        && await ledger.packageControlReady(a!.work,slot?.partition_index,arn,now);
      const runningControl = !forceStop && (packageControl
        || (timelyStart && now * 1000 - started >= MEDIUM_STOP_CONTROL_RUNNING_SECONDS * 1000));""")
    replace(path,"      if (forceStop || runningControl || (created && taskLimit !== undefined && now * 1000 - created >= taskLimit * 1000)) {",
      """      const packageExpiry = packageBinding && slot && now >= Math.min(a!.deadline-80,slot.reserved_at+900);
      if (forceStop || runningControl || packageExpiry || (created && taskLimit !== undefined && now * 1000 - created >= taskLimit * 1000)) {""")

    path=lib/"execution-coordinator.ts"
    replace(path,"import { FixedStudyPhaseStore, tickFixedStudyPhase } from './chapter4-phase-execution.js';",
      """import { FixedStudyPhaseStore, tickFixedStudyPhase } from './chapter4-phase-execution.js';
import { knownChapter4Package } from './chapter4-package-contract.js';
import { tickChapter4Package } from './chapter4-package-orchestration.js';""")
    replace(path,"    if (fixed?.mode) {",
      """    const packageBinding = knownChapter4Package(message);
    if (/^v2-ch4[qr]-202612-s8-/.test(id) && (!packageBinding || !medium)) throw Error('Package admission does not match the frozen grid');
    if (packageBinding) {
      const input = await new InputRegistry(this.doc,table).resolve(message);
      const bytes = await this.artifacts.get(message,input), store = new FixedStudyPhaseStore(this.doc,message);
      await this.callback.heartbeat(message);
      const pollEnd = Date.now()+28_000;
      do {
        const milliseconds = Date.now(), seconds = Math.floor(milliseconds/1000);
        if (seconds >= admission.admission.deadline || await this.ledger.externallyCancelled(id)) return this.failClosed(message);
        const token = (lane: 0 | 1) => row[`launch${lane}`];
        const missing = (e: unknown) => e instanceof Error && e.message === 'launch reservation absent';
        const result = await tickChapter4Package(message,bytes,input,admission.admission.envelope.imageDigest,
          admission.admission.deadline*1000,milliseconds,store,this.artifacts,{
          slot: async lane => {
            try { return await this.ledger.slot(id,token(lane)) as {status:'RESERVED'|'STOPPED';reserved_at:number;task_arn?:string}; }
            catch(e) { if(!missing(e)) throw e; }
          },
          start: async lane => {
            await this.ledger.reserve(id,token(lane),seconds,lane);
            await this.launcher.launch(id,token(lane),seconds);
          },
          stopped: lane => this.launcher.observePackageStopped(id,token(lane),lane),
          counts: async () => {
            const row = await this.ledger.inspect(id);
            return {starts:row.starts,active:row.active,cancelled:row.cancelled};
          },
        });
        if (result) return this.publishCompletion(message,await this.artifacts.put(message,Buffer.from(JSON.stringify(result))));
        await wait(1000);
      } while (Date.now() < pollEnd);
      return 'pending';
    }
    if (fixed?.mode) {""")
    replace(path,"    if (fixedStudyIdentity(message.experimentId)) {",
      "    if (fixedStudyIdentity(message.experimentId) || knownChapter4Package(message)) {")

    path=lib/"cloud-worker-main.ts"
    replace(path,"import { FixedStudyPhaseStore, fixedStudyTaskArn, runPhasedFixedStudyWorker } from './chapter4-phase-execution.js';",
        """import { FixedStudyPhaseStore, fixedStudyTaskArn, runPhasedFixedStudyWorker } from './chapter4-phase-execution.js';
import { knownChapter4Package } from './chapter4-package-contract.js';
import { runChapter4PackageWorker } from './chapter4-package-orchestration.js';""")
    replace(path,"  const bucket = process.env.ARTIFACT_BUCKET, queueUrl = process.env.EXECUTION_QUEUE_URL;",
      """  const packageWork = id && hash && knownChapter4Package({experimentId:id,configurationHash:hash,taskClass:'execution'});
  const bucket = process.env.ARTIFACT_BUCKET, queueUrl = process.env.EXECUTION_QUEUE_URL;""")
    replace(path,"|| remaining > 600000) throw new Error('invalid cloud worker configuration');",
            "|| remaining > (packageWork ? 900000 : 600000)) throw new Error('invalid cloud worker configuration');")
    replace(path,"    if (fixed?.mode) {",
      """    if (/^v2-ch4[qr]-202612-s8-/.test(id)) {
      if (!packageWork || (partition !== 0 && partition !== 1) || !partitionMode || interruptionSpec
        || manifest.chapter4_package !== 'chapter4-cloud-package-input.1'
        || process.env.ADAPTIVE_RHO_MEDIUM_PROFILE !== MEDIUM_CALIBRATION_STAGE_A) throw Error('Unbound S8 worker route');
      const job = delivery.message, transport = new ArtifactTransport(s3,bucket,131072);
      const input = await transport.get(job,await registry.resolve(job));
      await runChapter4PackageWorker(job,input,deadline*1000,partition,await fixedStudyTaskArn(process.env,abort.signal),
        new FixedStudyPhaseStore(doc,job),transport,abort.signal);
      return;
    }
    if (fixed?.mode) {""")


if __name__=="__main__":
    parser=ArgumentParser(description=__doc__)
    for key in ("repository","candidate","fixed","package"):
        parser.add_argument(key,type=Path)
    opts=parser.parse_args()
    project(opts.repository,opts.candidate,opts.fixed,opts.package)
