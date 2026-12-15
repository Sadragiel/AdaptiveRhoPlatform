/** Offline preflight matching the durable store's unchanged 24-hour/month guard.
 * No funding, scheduling or automatic expiry extension. */
export function reviewScientificRegistrationWindowV2(now: number, deadline: number, minimumRemainingSeconds = 1) {
  for (const n of [now, deadline, minimumRemainingSeconds])
    if (!Number.isSafeInteger(n) || n < 1) throw Error('invalid registration window');
  const remaining = deadline - now;
  if (remaining < minimumRemainingSeconds || remaining > 86400
    || new Date(now * 1000).toISOString().slice(0, 7) !== new Date(deadline * 1000).toISOString().slice(0, 7))
    throw Error('registration window exceeds 24 hours, month boundary, or remaining margin');
  return { remainingSeconds: remaining, deadline };
}

/** Freeze only after cost/protocol readiness, not during package publication.
 * The 20h proposed window leaves four hours below the durable 24h maximum;
 * require at least two hours left again before the eventual paid launch. */
export function proposeScientificRegistrationWindowV2(now: number) {
  const deadline = now + 20 * 3600;
  reviewScientificRegistrationWindowV2(now, deadline, 2 * 3600);
  return { deadline, minimumRemainingSeconds: 2 * 3600 };
}
