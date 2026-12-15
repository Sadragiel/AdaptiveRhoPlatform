/** Bounds enforced by the pinned worker, including NOT_READY and pre/post guards.
 * This is not a quota against arbitrary holders of IAM credentials. */
export const adaptiveReadyProbes=8;
export const adaptiveFixedWorkerGuards=3;
// The deployed Function URL Lambda has a 15-second timeout. Allow two seconds
// for signing, cold-start handoff and response transfer. The caller still
// enforces its outer readiness or task deadline and never retries a POST.
export const adaptiveGatewayRequestTimeoutMilliseconds=17000;
export function adaptiveGatewayCallsPerStart(maximumSamples:number){
 if(!Number.isSafeInteger(maximumSamples)||maximumSamples<2||maximumSamples>128)throw Error('invalid adaptive sample limit');
 return adaptiveReadyProbes+1+adaptiveFixedWorkerGuards+2*maximumSamples;
}
