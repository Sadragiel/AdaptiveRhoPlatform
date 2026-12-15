/** Offline deployment gate; never silently truncate or deduplicate network input. */
export function reviewedPublicSubnets(value: string): string[] {
  const ids = value.split(',');
  if (ids.length < 1 || ids.length > 2 || new Set(ids).size !== ids.length
    || ids.some(id => !/^subnet-[a-f0-9]+$/.test(id))) {
    throw new Error('ReviewedPublicSubnets must contain one or two distinct subnet IDs; review routing separately');
  }
  return ids;
}
