import { PutCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { contentHash } from './cloud-worker-contract.js';
import {
  parseScientificUpstreamBindingV2,
  readScientificUpstreamRegistryItemV2,
  scientificUpstreamRegistryKeyV2,
  type ScientificUpstreamBindingV2,
  type ScientificUpstreamProfileV2,
} from './scientific-upstream-registry-v2.js';

const encode = (value: unknown) => JSON.stringify(value);
const digest = (value: unknown) => contentHash(Buffer.from(encode(value)));
const rate = (value: unknown) => typeof value === 'string'
  && /^[A-Za-z0-9._-]{1,128}$/.test(value);

export interface ScientificUpstreamBindingRenewalWindowV2 {
  now: number;
  deadline: number;
  rateId: string;
  rateExpiry: number;
  observerAvailableMicroUsd: 160000;
  otherServicesMicroUsd: 419000;
  expectedBeforeDigest: string;
}

export interface ScientificUpstreamBindingRenewalV2 {
  profile: ScientificUpstreamProfileV2;
  window: ScientificUpstreamBindingRenewalWindowV2;
  before: ScientificUpstreamBindingV2;
  after: ScientificUpstreamBindingV2;
  beforeDigest: string;
  afterDigest: string;
  changedPaths: readonly string[];
}

const changedPaths = Object.freeze([
  'dispatcher.observer.observerPlan.rateId',
  'dispatcher.observer.observerPlan.rateValidUntil',
  'dispatcher.observer.availableMicroUsd',
  'launch.deadline',
  'launch.observerPlan.rateId',
  'launch.observerPlan.rateValidUntil',
  'launch.otherServicesMicroUsd',
  'launch.rateExpiry',
  'launch.rateId',
] as const);

/**
 * Renew only the volatile admission window in an otherwise exact, already
 * deployed upstream binding. This is deliberately separate from ordinary
 * insert-only registration and is intended for one approved technical run.
 */
export function planScientificUpstreamBindingRenewalV2(
  profileRaw: ScientificUpstreamProfileV2,
  beforeRaw: ScientificUpstreamBindingV2,
  window: ScientificUpstreamBindingRenewalWindowV2,
): ScientificUpstreamBindingRenewalV2 {
  const profile = structuredClone(profileRaw);
  const before = parseScientificUpstreamBindingV2(profile, encode(beforeRaw));
  if (!Number.isSafeInteger(window.now) || window.now < 0
    || !Number.isSafeInteger(window.deadline) || window.deadline <= window.now
    || window.deadline > window.now + 57600
    || !Number.isSafeInteger(window.rateExpiry) || window.rateExpiry < window.deadline
    || window.rateExpiry > window.deadline + 3600
    || window.observerAvailableMicroUsd !== 160000
    || window.otherServicesMicroUsd !== 419000
    || !rate(window.rateId)
    || !/^sha256:[a-f0-9]{64}$/.test(window.expectedBeforeDigest)
    || digest(before) !== window.expectedBeforeDigest) throw Error('invalid upstream renewal window');

  const after = structuredClone(before);
  after.launch.deadline = window.deadline;
  after.launch.rateId = window.rateId;
  after.launch.rateExpiry = window.rateExpiry;
  after.launch.observerPlan.rateId = window.rateId;
  after.launch.observerPlan.rateValidUntil = window.rateExpiry;
  after.dispatcher.observer.observerPlan.rateId = window.rateId;
  after.dispatcher.observer.observerPlan.rateValidUntil = window.rateExpiry;
  after.dispatcher.observer.availableMicroUsd = window.observerAvailableMicroUsd;
  after.launch.otherServicesMicroUsd = window.otherServicesMicroUsd;
  parseScientificUpstreamBindingV2(profile, encode(after));

  const masked = structuredClone(after);
  masked.launch.deadline = before.launch.deadline;
  masked.launch.rateId = before.launch.rateId;
  masked.launch.rateExpiry = before.launch.rateExpiry;
  masked.launch.observerPlan.rateId = before.launch.observerPlan.rateId;
  masked.launch.observerPlan.rateValidUntil = before.launch.observerPlan.rateValidUntil;
  masked.dispatcher.observer.observerPlan.rateId = before.dispatcher.observer.observerPlan.rateId;
  masked.dispatcher.observer.observerPlan.rateValidUntil = before.dispatcher.observer.observerPlan.rateValidUntil;
  masked.dispatcher.observer.availableMicroUsd = before.dispatcher.observer.availableMicroUsd;
  masked.launch.otherServicesMicroUsd = before.launch.otherServicesMicroUsd;
  if (encode(masked) !== encode(before)) throw Error('upstream renewal changed immutable semantics');
  if (after.launch.observerPlan.rateId !== after.dispatcher.observer.observerPlan.rateId
    || after.launch.observerPlan.rateValidUntil !== after.dispatcher.observer.observerPlan.rateValidUntil)
    throw Error('upstream renewal rate views differ');

  return {
    profile,
    window: structuredClone(window),
    before: structuredClone(before),
    after,
    beforeDigest: digest(before),
    afterDigest: digest(after),
    changedPaths,
  };
}

/**
 * One conditional PutItem. The exact previously observed row must still be
 * present, so a concurrent or manually changed binding fails without retry.
 * No delete, scan, fallback principal, or automatic replay is provided here.
 */
export async function applyScientificUpstreamBindingRenewalV2(
  db: DynamoDBDocumentClient,
  renewalRaw: ScientificUpstreamBindingRenewalV2,
  signal: AbortSignal,
  beforeWrite:()=>void=()=>{},
) {
  signal.throwIfAborted();
  if (await db.config.region() !== 'us-east-1' || await db.config.maxAttempts() !== 1)
    throw Error('upstream renewal requires regional no-retry client');
  const renewal = planScientificUpstreamBindingRenewalV2(
    renewalRaw.profile,
    renewalRaw.before,
    renewalRaw.window,
  );
  if (encode(renewal) !== encode(renewalRaw))
    throw Error('upstream renewal plan changed');

  const key = scientificUpstreamRegistryKeyV2(renewal.profile.campaignId);
  const item = {
    ...key,
    version: '14B.scientific-upstream-registry.1',
    state: 'SEALED',
    profile_hash: digest(renewal.profile),
    canonical: encode(renewal.after),
    digest: renewal.afterDigest,
  };
  beforeWrite();
  await db.send(new PutCommand({
    TableName: 'adaptive-rho-dev-control-metadata',
    Item: item,
    ConditionExpression: '#version = :version AND #state = :state AND profile_hash = :profile AND digest = :before',
    ExpressionAttributeNames: {'#version': 'version', '#state': 'state'},
    ExpressionAttributeValues: {
      ':version': '14B.scientific-upstream-registry.1',
      ':state': 'SEALED',
      ':profile': item.profile_hash,
      ':before': renewal.beforeDigest,
    },
  }), {abortSignal: signal});
  signal.throwIfAborted();
  return item;
}

export function verifyScientificUpstreamBindingRenewalReadbackV2(
  renewal: ScientificUpstreamBindingRenewalV2,
  row: unknown,
) {
  const after = readScientificUpstreamRegistryItemV2(renewal.profile, row);
  if (encode(after) !== encode(renewal.after) || digest(after) !== renewal.afterDigest)
    throw Error('upstream renewal readback differs');
  return {verified: true as const, digest: renewal.afterDigest};
}
