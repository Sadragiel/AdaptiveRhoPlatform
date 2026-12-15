/** Conservative maximum purchased read sizes for the application-written
 * flat monitor records. The writer and commissioning quote use the same limits.
 * The contract relies on the fresh campaign's exclusive, scoped write path. */
export const pilotMonitorItemBytes = Object.freeze({
  campaign: 8 * 1024,
  binding: 20 * 1024,
  claim: 4 * 1024,
});

export function assertPilotMonitorItemBytes(kind: keyof typeof pilotMonitorItemBytes, item: Record<string, unknown>) {
  // DynamoDB sizes flat string attributes in UTF-8 bytes, plus attribute names.
  // Charge numbers more than the SDK's decimal representation and leave space
  // for item overhead without relying on marshal representation or free units.
  let bytes = 128;
  for (const [name, value] of Object.entries(item)) {
    bytes += Buffer.byteLength(name);
    if (typeof value === 'string') bytes += Buffer.byteLength(value);
    else if (typeof value === 'number' && Number.isSafeInteger(value)) bytes += String(value).length + 8;
    else throw new Error('unexpected pilot monitor item type');
  }
  if (bytes > pilotMonitorItemBytes[kind]) throw new Error('pilot monitor item exceeds its priced size');
}
