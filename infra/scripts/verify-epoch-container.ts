import { DynamoDBClient, CreateTableCommand, ListTablesCommand } from '@aws-sdk/client-dynamodb';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyEpochScientificLocal } from './verify-epoch-scientific-local.js';

async function main() {
  const endpoint = 'http://127.0.0.1:8000';
  const raw = new DynamoDBClient({ endpoint, region: 'us-east-1', maxAttempts: 1,
    credentials: { accessKeyId: 'localtest', secretAccessKey: 'localtest' },
    requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 } });
  try {
    for (let i = 0; ; i++) {
      try { await raw.send(new ListTablesCommand({ Limit: 1 })); break; }
      catch (error) { if (i === 30) throw error; await delay(250); }
    }
    await raw.send(new CreateTableCommand({ TableName: 'adaptive-rho-dev-control-metadata', BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }] }));
    await verifyEpochScientificLocal(raw, endpoint, { fixtureRoot: '/fixtures',
      dll: '/app/worker/AdaptiveRho.Worker.dll', dotnet: '/usr/share/dotnet/dotnet',
      outputParent: '/output', completeEntry: true });
  } finally { raw.destroy(); }
}
main().catch(error => { console.error(JSON.stringify({ failed: true, type: error.name, message: error.message })); process.exitCode = 1; });
