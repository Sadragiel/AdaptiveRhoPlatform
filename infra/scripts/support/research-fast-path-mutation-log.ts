/** One campaign-scoped, append-only local mutation ledger for the new fast
 * path. No AWS adapter is instantiated here. An unresolved intent is a fence,
 * not evidence that a request failed or permission to send it again. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, openSync, writeSync, fsyncSync, closeSync, readFileSync,
  existsSync, lstatSync, readdirSync, unlinkSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';

export interface FastPathMutationIdentity {
  operationId: string;
  target: string;
  requestHash: string;
}
type Kind = 'intent' | 'response' | 'readback';
const digest = /^sha256:[a-f0-9]{64}$/;
const operation = /^[a-z][a-z0-9-]{0,79}$/;
const canonical = (value: unknown) => JSON.stringify(value) + '\n';

export class ResearchFastPathMutationLog {
  private owner?: string;
  private readonly lock: string;
  constructor(private readonly directory: string, readonly campaignId: string) {
    assert(isAbsolute(directory));
    assert(/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(campaignId));
    mkdirSync(directory, {recursive: true});
    const info = lstatSync(directory);
    assert(info.isDirectory() && !info.isSymbolicLink(), 'invalid ledger directory');
    this.lock = join(directory, 'active-session.json');
  }
  beginSession() {
    assert(!this.owner, 'session already active');
    const owner = randomUUID();
    this.writeFile(this.lock, {schema: 'research-fast-path-session.1', campaignId: this.campaignId,
      owner, pid: process.pid});
    this.owner = owner;
  }
  endSession() {
    this.assertOwner();
    unlinkSync(this.lock);
    this.owner = undefined;
  }
  /** A power loss leaves the lock in place. Recover only if the exact previous
   * owner is known and its PID is demonstrably absent; a reused PID fails shut. */
  recoverAbandonedSession(expectedOwner: string) {
    assert(!this.owner && /^[0-9a-f-]{36}$/.test(expectedOwner));
    const lock = this.readFile(this.lock);
    assert.equal(lock?.schema, 'research-fast-path-session.1');
    assert.equal(lock?.campaignId, this.campaignId);
    assert.equal(lock?.owner, expectedOwner, 'session identity mismatch');
    assert(Number.isSafeInteger(lock.pid) && lock.pid > 0);
    try {process.kill(lock.pid, 0); throw Error('prior process may still be active');}
    catch (error: any) {if (error.code !== 'ESRCH') throw error;}
    unlinkSync(this.lock);
  }
  private assertOwner() {
    assert(this.owner, 'no active ledger session');
    const lock = this.readFile(this.lock);
    assert.equal(lock?.owner, this.owner, 'ledger session changed');
    assert.equal(lock?.pid, process.pid);
  }
  private path(id: string, kind: Kind) {
    assert.match(id, operation);
    return join(this.directory, `${id}.${kind}.json`);
  }
  private writeFile(path: string, value: unknown) {
    const raw = canonical(value), fd = openSync(path, 'wx', 0o600);
    try {writeSync(fd, raw); fsyncSync(fd);} finally {closeSync(fd);}
  }
  private readFile(path: string): any | undefined {
    if (!existsSync(path)) return undefined;
    const info = lstatSync(path);
    assert(info.isFile() && !info.isSymbolicLink() && info.size <= 4096, 'invalid ledger record');
    const raw = readFileSync(path, 'utf8'), value = JSON.parse(raw);
    assert.equal(raw, canonical(value), 'noncanonical ledger record');
    return value;
  }
  private read(identity: FastPathMutationIdentity, kind: Kind) {
    const row = this.readFile(this.path(identity.operationId, kind));
    if (!row) return undefined;
    assert.equal(row.schema, 'research-fast-path-mutation.1');
    assert.equal(row.campaignId, this.campaignId);
    assert.equal(row.operationId, identity.operationId);
    assert.equal(row.target, identity.target);
    assert.equal(row.requestHash, identity.requestHash);
    assert.equal(row.kind, kind);
    assert(Number.isSafeInteger(row.at) && row.at >= 0);
    return row;
  }
  status(identity: FastPathMutationIdentity): 'absent' | 'unresolved' | 'complete' {
    this.validate(identity);
    const intent = this.read(identity, 'intent'), response = this.read(identity, 'response'),
      readback = this.read(identity, 'readback');
    assert(!response || intent, 'orphan response');
    assert(!readback || intent, 'orphan readback');
    if (!intent) return 'absent';
    if (response) {
      assert(response.at >= intent.at);
      assert(response.requestId === 'UNKNOWN' || (typeof response.requestId === 'string' && response.requestId.length > 0));
    }
    if (!readback) return 'unresolved';
    assert(readback.at >= intent.at && readback.confirmed === true);
    assert.match(readback.observedHash, digest);
    return 'complete';
  }
  completedReadbackHash(identity: FastPathMutationIdentity): string {
    assert.equal(this.status(identity), 'complete');
    return this.read(identity, 'readback').observedHash;
  }
  private validate(identity: FastPathMutationIdentity) {
    assert.match(identity.operationId, operation);
    assert(typeof identity.target === 'string' && identity.target.length > 0 && identity.target.length <= 1024);
    assert.match(identity.requestHash, digest);
  }
  claim(identity: FastPathMutationIdentity, at: number) {
    this.assertOwner(); this.validate(identity);
    assert(Number.isSafeInteger(at) && at >= 0);
    assert.equal(this.status(identity), 'absent', 'operation already recorded');
    for (const filename of readdirSync(this.directory).filter(name => name.endsWith('.intent.json'))) {
      const id = filename.slice(0, -'.intent.json'.length);
      if (id === identity.operationId) continue;
      const row = this.readFile(this.path(id, 'intent'));
      assert.equal(row?.campaignId, this.campaignId);
      assert.equal(this.status({operationId: id, target: row.target, requestHash: row.requestHash}),
        'complete', `unresolved prior mutation: ${id}`);
    }
    this.writeFile(this.path(identity.operationId, 'intent'),
      {schema: 'research-fast-path-mutation.1', campaignId: this.campaignId, ...identity, kind: 'intent', at});
  }
  recordResponse(identity: FastPathMutationIdentity, at: number, requestId: string | 'UNKNOWN') {
    this.assertOwner(); assert.equal(this.status(identity), 'unresolved');
    assert(Number.isSafeInteger(at) && at >= 0);
    assert(requestId === 'UNKNOWN' || (typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 256));
    this.writeFile(this.path(identity.operationId, 'response'),
      {schema: 'research-fast-path-mutation.1', campaignId: this.campaignId, ...identity, kind: 'response', at, requestId});
  }
  reconcileReadback(identity: FastPathMutationIdentity, at: number, observedHash: string, confirmed: true) {
    this.assertOwner(); assert.equal(this.status(identity), 'unresolved');
    assert(Number.isSafeInteger(at) && at >= 0);
    assert.match(observedHash, digest);
    assert.equal(confirmed, true, 'readback did not confirm requested effect');
    this.writeFile(this.path(identity.operationId, 'readback'),
      {schema: 'research-fast-path-mutation.1', campaignId: this.campaignId, ...identity,
        kind: 'readback', at, observedHash, confirmed});
  }
}

export interface ResearchFastPathMutationPorts {
  /** Called before the intent. Fresh deployment, budget, workload and
   * permission checks belong here, not in the journal. */
  preflight(): Promise<void>;
  /** One SDK attempt only. A thrown or missing reply is UNKNOWN, not a retry. */
  mutate(): Promise<{requestId: string}>;
  /** Existing adapter must verify exact durable target semantics, not simply
   * existence or HTTP success. The journal stores only its result hash. */
  readback(): Promise<{observedHash: string; confirmed: true}>;
}

/** Thin bridge for existing mutation adapters. An incomplete intent fences
 * this path until a separate read-only reconciliation is reviewed. */
export async function executeResearchFastPathMutation(
  log: ResearchFastPathMutationLog, identity: FastPathMutationIdentity,
  ports: ResearchFastPathMutationPorts, now = () => Math.floor(Date.now() / 1000),
) {
  const state = log.status(identity);
  if (state === 'unresolved') throw Error(`unresolved mutation: ${identity.operationId}`);
  if (state === 'complete') {
    const observed = await ports.readback();
    assert.equal(observed.confirmed, true);
    assert.equal(observed.observedHash, log.completedReadbackHash(identity), 'completed mutation drift');
    return {status: 'adopted' as const, observedHash: observed.observedHash};
  }
  await ports.preflight();
  log.claim(identity, now());
  let reply: {requestId: string};
  try {reply = await ports.mutate();}
  catch (error) {
    log.recordResponse(identity, now(), 'UNKNOWN');
    throw error;
  }
  log.recordResponse(identity, now(), reply.requestId);
  const observed = await ports.readback();
  assert.equal(observed.confirmed, true);
  log.reconcileReadback(identity, now(), observed.observedHash, true);
  return {status: 'completed' as const, observedHash: observed.observedHash};
}
