import {contentHash} from './cloud-worker-contract.js';
import {parseAdaptiveLaunchEnvelope,type AdaptiveLaunchEnvelope} from './adaptive-launch-coordinator.js';

const encode=(v:unknown)=>JSON.stringify(v),digest=(s:string)=>contentHash(Buffer.from(s));
const exact=(v:any,keys:string[])=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join('|')!==[...keys].sort().join('|'))throw Error('invalid launch capsule fields');};
/** Only these two typed slots are late-bound, not arbitrary string replacement.
 * Context comes from RIC and is checked against isolated Lambda credentials by
 * the installed host before it reads this immutable, version/hash-pinned object.
 * Qualified invocation IAM + final workflow readback still require approval. */
export const adaptiveLaunchSelf='$AWS_LAMBDA_INVOKED_ARN' as const;
export interface AdaptiveLaunchCapsule {
 schemaVersion:'14B.adaptive-launch-capsule.1'|'14B.adaptive-launch-capsule.2';
 envelope:string;financialEvidence:string;serviceReview:string;
}
function invocation(context:{invokedFunctionArn:string;functionVersion:string}){
 const m=typeof context.invokedFunctionArn==='string'?/^arn:aws:lambda:us-east-1:([0-9]{12}):function:adaptive-rho-dev-adaptive-launch:([1-9][0-9]{0,8})$/.exec(context.invokedFunctionArn):null;
 if(!m||/[\r\n]/.test(context.invokedFunctionArn)||m[2]!==context.functionVersion)throw Error('unqualified launch capsule invocation');
 return context.invokedFunctionArn;
}
/** Pure build step. Neither source document contains invokerArn. Do not invent
 * a future version to create this capsule. After publication, bind to observed
 * context and run the full envelope/evidence gates BEFORE paid-run approval.
 * No peer function version, scientific setting or financial amount is removed. */
export function adaptiveLaunchDeploymentCapsule(envelope:Omit<AdaptiveLaunchEnvelope,'invokerArn'>,financialEvidence:string,serviceReview:string):AdaptiveLaunchCapsule {
 if(Object.hasOwn(envelope,'invokerArn'))throw Error('launch deployment must not guess its own ARN');
 const review=JSON.parse(serviceReview);
 if(!review||typeof review!=='object'||Array.isArray(review)||encode(review)!==serviceReview||Object.hasOwn(review,'invokerArn')||
  envelope.financial.evidenceHash!==digest(financialEvidence)||envelope.financial.serviceBoundsHash!==digest(serviceReview))throw Error('unreviewed launch capsule source');
 review.invokerArn=adaptiveLaunchSelf;
 const e={...structuredClone(envelope),invokerArn:adaptiveLaunchSelf};e.financial.serviceBoundsHash=digest(encode(review));
 return {schemaVersion:'14B.adaptive-launch-capsule.2',envelope:encode(e),financialEvidence,serviceReview:encode(review)};
}
/** The capsule bytes retain their original S3 pin. The derived envelope/review
 * hashes represent the deterministic expansion and are recorded by existing
 * admission/start adapters. Never use the derived hash as an S3 descriptor. */
export function bindAdaptiveLaunchCapsule(raw:string,context:{invokedFunctionArn:string;functionVersion:string}){
 const invoked=invocation(context);
 if(typeof raw!=='string'||Buffer.byteLength(raw)>200000)throw Error('oversized launch capsule');
 const c=JSON.parse(raw) as AdaptiveLaunchCapsule;exact(c,['schemaVersion','envelope','financialEvidence','serviceReview']);
 if(encode(c)!==raw||!['14B.adaptive-launch-capsule.1','14B.adaptive-launch-capsule.2'].includes(c.schemaVersion)||
  [c.envelope,c.financialEvidence,c.serviceReview].some(s=>typeof s!=='string'))throw Error('invalid launch capsule');
 let envelopeRaw=c.envelope,reviewRaw=c.serviceReview;
 if(c.schemaVersion==='14B.adaptive-launch-capsule.2'){
  const e=JSON.parse(envelopeRaw),review=JSON.parse(reviewRaw);
  if(encode(e)!==envelopeRaw||encode(review)!==reviewRaw||e?.invokerArn!==adaptiveLaunchSelf||review?.invokerArn!==adaptiveLaunchSelf||
   e.financial?.serviceBoundsHash!==digest(reviewRaw))throw Error('invalid launch self-binding slots/pin');
  e.invokerArn=invoked;review.invokerArn=invoked;reviewRaw=encode(review);e.financial.serviceBoundsHash=digest(reviewRaw);envelopeRaw=encode(e);
 }
 const envelope=parseAdaptiveLaunchEnvelope(envelopeRaw,digest(envelopeRaw));
 if(envelope.invokerArn!==invoked||envelope.financial.evidenceHash!==digest(c.financialEvidence)||envelope.financial.serviceBoundsHash!==digest(reviewRaw))
  throw Error('launch capsule differs from installed invocation/evidence');
 return {envelope,envelopeRaw,financialEvidence:c.financialEvidence,serviceReview:reviewRaw,sourceCapsuleHash:digest(raw)};
}
