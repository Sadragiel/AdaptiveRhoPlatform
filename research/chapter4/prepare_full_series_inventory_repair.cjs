// Apply the separately reviewed local scale repair. No AWS clients or credentials.
const fs = require('node:fs');
const assert = require('node:assert/strict');

function patch(file, current, next) {
  const original = fs.readFileSync(file, 'utf8');
  if (original.includes(next)) return;
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const normalized = original.replace(/\r\n/g, '\n');
  if (normalized.includes(next)) return;
  assert(normalized.includes(current), file);
  fs.writeFileSync(file, normalized.replace(current, next).replace(/\n/g, newline));
}

patch('lib/adaptive-registered-hosts.ts',
  "ConsistentRead:true,Limit:100,\n    FilterExpression:'begins_with(pk, :prefix) AND sk = :session'",
  "ConsistentRead:true,Limit:256,\n    FilterExpression:'begins_with(pk, :prefix) AND sk = :session'");
patch('lib/adaptive-registered-hosts.ts', 'while making\n  // exhaustion an explicit fail-closed pagination result.',
  'while making\n  // exhaustion an explicit fail-closed pagination result. The wider page is\n  // sized for the frozen Chapter 4 series without additional requests or privileges.');

patch('lib/durable-execution.ts', '  async activeAdmissions() {', '  async activeAdmissions(reconcilableOnly = false) {');
patch('lib/durable-execution.ts',
  "FilterExpression: '#kind = :kind', ExpressionAttributeNames: { '#kind': 'kind' },\n        ExpressionAttributeValues: { ':kind': 'ADMISSION' }, ExclusiveStartKey: cursor",
  `FilterExpression: reconcilableOnly
          ? '#kind = :kind AND attribute_not_exists(reconciliation_settled)' : '#kind = :kind',
        ExpressionAttributeNames: { '#kind': 'kind' },
        ExpressionAttributeValues: { ':kind': 'ADMISSION' }, ExclusiveStartKey: cursor`);
patch('lambda/execution-reconciler-handler.ts', 'await runtime.ledger.activeAdmissions()', 'await runtime.ledger.activeAdmissions(true)');
patch('lib/execution-coordinator.ts', `  private async markDelivered(message: WorkMessage) {
    await this.doc.send(new UpdateCommand({ TableName: table, Key: callbackKey(message.experimentId),
      ConditionExpression: 'task_token = :token', UpdateExpression: 'SET delivered = :true',
      ExpressionAttributeValues: { ':token': message.taskToken, ':true': true } }));
  }`,
`  private async markDelivered(message: WorkMessage) {
    const update = { TableName: table, Key: callbackKey(message.experimentId),
      ConditionExpression: 'task_token = :token', UpdateExpression: 'SET delivered = :true',
      ExpressionAttributeValues: { ':token': message.taskToken, ':true': true } };
    if (fixedStudyIdentity(message.experimentId)) {
      await this.doc.send(new TransactWriteCommand({ TransactItems: [
        { Update: update },
        { Update: { TableName: table, Key: { pk: \`ADMISSION#\${message.experimentId}\`, sk: 'STATE' },
          ConditionExpression: 'active = :zero AND #a.#w.#h = :hash AND attribute_exists(medium_calibration)',
          ExpressionAttributeNames: { '#a': 'admission', '#w': 'work', '#h': 'configurationHash' },
          UpdateExpression: 'SET reconciliation_settled = :true',
          ExpressionAttributeValues: { ':zero': 0, ':hash': message.configurationHash, ':true': true } } },
      ] }));
      return;
    }
    await this.doc.send(new UpdateCommand(update));
  }`);
patch('test/adaptive-registered-hosts.test.ts',
  "const f=await setup(),x=emptyWatchdog();let pages=0;",
  "const f=await setup(),x=emptyWatchdog();let pages=0, remaining=32_000;");
patch('test/adaptive-registered-hosts.test.ts',
  'pages++;return {Items:[],...(pages<17?{LastEvaluatedKey:{pk:`page-${pages}`,sk:\'cursor\'}}:{})};',
  `assert.equal(c.input.Limit,256);
   pages++;remaining-=c.input.Limit;
   return {Items:[],...(remaining>0?{LastEvaluatedKey:{pk:\`page-\${pages}\`,sk:'cursor'}}:{})};`);
patch('test/adaptive-registered-hosts.test.ts', 'assert.equal(pages,17);', 'assert.equal(pages,125);');
patch('test/adaptive-registered-hosts.test.ts', "test('pre-registry adaptive audit accepts the seventeenth table page and remains bounded'",
  "test('pre-registry adaptive audit covers the full Chapter 4 volume and remains bounded'");
patch('test/chapter4-fixed-study.test.ts',
  "    if (command.constructor.name === 'TransactWriteCommand' || command.constructor.name === 'UpdateCommand') return {};",
  `    if (command.constructor.name === 'TransactWriteCommand') {
      const terminal = command.input.TransactItems.find((entry: any) =>
        entry.Update?.UpdateExpression.includes('reconciliation_settled'));
      if (terminal) {
        assert(closed, 'Cannot skip an admission before ECS capacity is released');
        assert.equal(terminal.Update.ExpressionAttributeValues[':hash'], f.work.configurationHash);
        events.push('settled');
      }
      return {};
    }
    if (command.constructor.name === 'UpdateCommand') return {};`);
patch('test/chapter4-fixed-study.test.ts', "assert.deepEqual(events,['heartbeat','callback']);",
  "assert.deepEqual(events,['heartbeat','callback','settled']);");
