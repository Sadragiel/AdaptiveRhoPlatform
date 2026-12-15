/** Diagnostic LOCAL adapter. Never imported by deployed code. Shadow reads are
 * only to a verified loopback DynamoDB Local and are excluded from workload
 * counts. No values, keys, credentials or tokens are included in the trace. */
import {GetCommand, type DynamoDBDocumentClient} from '@aws-sdk/lib-dynamodb';
import {priceAdaptiveDynamoItems, type DynamoCostItem} from '../../lib/adaptive-cost-inventory.js';

/** Conservative item size for this trace: numbers use 21 bytes rather than
 * claiming JSON length is DynamoDB's numeric representation. Maps/lists include
 * their per-container and per-element overhead. No indexes in the local table. */
export function localDynamoItemBytes(item: Record<string, unknown> | undefined): number {
  const value = (v: unknown): number => {
    if (v === null || typeof v === 'boolean') return 1;
    if (typeof v === 'string') return Buffer.byteLength(v);
    if (typeof v === 'number' && Number.isFinite(v)) return 21;
    if (v instanceof Uint8Array) return v.byteLength;
    if (Array.isArray(v)) return 3 + v.reduce((n, x) => n + 1 + value(x), 0);
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype)
      return 3 + Object.entries(v).reduce((n, [k, x]) => n + Buffer.byteLength(k) + 1 + value(x), 0);
    throw Error('unsupported local cost-trace attribute');
  };
  return item ? Object.entries(item).reduce((n, [k, v]) => n + Buffer.byteLength(k) + value(v), 0) : 0;
}

export async function instrumentLocalDynamoCost(db: DynamoDBDocumentClient) {
  const ep = await db.config.endpoint?.();
  if (!ep || ep.hostname !== '127.0.0.1' || ep.protocol !== 'http:' || !Number.isInteger(ep.port) ||
    await db.config.maxAttempts() !== 1) throw Error('cost trace requires explicit loopback endpoint and no retries');
  const events: {sequence: number; command: string; succeeded: boolean; items: DynamoCostItem[]}[] = [];
  let sequence = 0, shadows = 0;
  const shadow = async (TableName: string, Key: Record<string, unknown>) => {
    if (!TableName || !Key || !Object.hasOwn(Key, 'pk') || !Object.hasOwn(Key, 'sk')) throw Error('unsupported trace table');
    shadows++;
    return (await db.send(new GetCommand({TableName, Key, ConsistentRead: true}))).Item;
  };
  const client = new Proxy(db, {get(target, key) {
    if (key !== 'send') return Reflect.get(target, key);
    return async (command: any, options: any) => {
      const commandName = command.constructor.name, id = ++sequence, x = command.input;
      if (id > 25000) throw Error('local trace workload limit');
      if (!['GetCommand', 'PutCommand', 'UpdateCommand', 'TransactWriteCommand'].includes(commandName)) throw Error('unsupported local trace command');
      const actions: {name: string; input: any; before: any}[] = [];
      const supplied = commandName === 'TransactWriteCommand' ? x.TransactItems.map((a: any) => {
        if (Object.keys(a).length !== 1) throw Error('invalid traced transaction');
        return [Object.keys(a)[0], Object.values(a)[0]];
      }) : commandName === 'GetCommand' ? [] : [[commandName.replace('Command',''), x]];
      for (const [name, input] of supplied) {
        if (!['Put', 'Update', 'ConditionCheck'].includes(name)) throw Error('unsupported traced action');
        const key = name === 'Put' ? {pk: input.Item.pk, sk: input.Item.sk} : input.Key;
        actions.push({name, input, before: await shadow(input.TableName, key)});
      }
      let succeeded = false, result: any;
      try {result = await (target.send as any)(command, options); succeeded = true; return result;}
      finally {
        const items: DynamoCostItem[] = [];
        if (commandName === 'GetCommand') {
          if (!succeeded) throw Error('local trace cannot size failed read');
          items.push({label: `${id}-get`, calls: 1, itemBytes: localDynamoItemBytes(result.Item), operation: 'strong-read'});
        }
        for (const [index, a] of actions.entries()) {
          const after = a.name === 'Update' ? await shadow(a.input.TableName, a.input.Key) : a.name === 'Put' ? a.input.Item : a.before;
          items.push({label: `${id}-${index}-${a.name}`, calls: 1,
            itemBytes: Math.max(localDynamoItemBytes(a.before), localDynamoItemBytes(after)),
            operation: commandName !== 'TransactWriteCommand' ? 'write' : a.name === 'ConditionCheck' ? 'transaction-condition' : 'transaction-write'});
        }
        events.push({sequence: id, command: commandName, succeeded, items});
      }
    };
  }});
  const report = () => {
    const ordered = [...events].sort((a,b) => a.sequence-b.sequence), items = ordered.flatMap(e => e.items);
    const priced = priceAdaptiveDynamoItems(items, {readNanoUsd: 125, writeNanoUsd: 625});
    return {schemaVersion: '14B.local-dynamo-cost-trace.1', awsCalls: 0, events: ordered,
      workloadCommands: sequence, diagnosticShadowReadsExcluded: shadows,
      maximumObservedItemBytes: Math.max(...items.map(i => i.itemBytes)),
      modeledMicroUsdAtPublicRates: priced.microUsd,
      readUnits: priced.lines.filter(l => l.unit === 'RRU').reduce((n,l) => n+l.units, 0),
      writeUnits: priced.lines.filter(l => l.unit === 'WRU').reduce((n,l) => n+l.units, 0),
      limitations: ['Local scenario includes fixture setup, tests, injected failures and cleanup.',
        'Not the whole future AWS campaign or an invoice measurement.',
        'Shadow reads can alter timing; concurrent before/after images are observations, not a serializable size proof.',
        'Every failed write is conservatively priced at max observed/proposed item size; no failure discount.',
        'Per-event monetary ceiling rounding is conservative; aggregate units are available for repricing.'],
      financialPass: false, launchAuthorized: false};
  };
  return {client, report};
}
