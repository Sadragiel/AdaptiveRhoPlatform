/** Separate partition permits IAM to make prepaid authority read-only to the
 * finalizer while allowing result/receipt writes. No legacy-key fallback. */
export function validatorGrantKeyV2(campaignId:string) {
  if(!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(campaignId))throw new Error('invalid grant campaign');
  return {pk:`SCIENTIFIC_VALIDATOR_GRANT#${campaignId}`,sk:'VALIDATOR_GRANT'};
}
