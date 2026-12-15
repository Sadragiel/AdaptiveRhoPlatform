import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import test from 'node:test';
import {build} from 'esbuild';

test('bundled adaptive hosts accept only their reviewed SDK command types', async () => {
  const {outputFiles} = await build({
    stdin: {
      resolveDir: resolve(__dirname, '..'),
      contents: `
        import {boundedAdaptiveLaunchClient} from './lib/adaptive-launch-host.js';
        import {boundedCompletionClient} from './lib/adaptive-completion-host.js';
        import {boundedWatchdogClient} from './lib/adaptive-watchdog-host.js';
        import {GetCommand, ScanCommand, TransactWriteCommand, UpdateCommand, DeleteCommand} from '@aws-sdk/lib-dynamodb';
        import {GetObjectCommand, HeadObjectCommand, PutObjectCommand, DeleteObjectCommand} from '@aws-sdk/client-s3';
        import {DescribeStateMachineCommand, StartExecutionCommand, SendTaskSuccessCommand} from '@aws-sdk/client-sfn';
        import {ListTasksCommand, DescribeTasksCommand, StopTaskCommand, RunTaskCommand} from '@aws-sdk/client-ecs';
        export const cases = [
          [boundedAdaptiveLaunchClient, 'db', [GetCommand, TransactWriteCommand], DeleteCommand],
          [boundedAdaptiveLaunchClient, 's3', [GetObjectCommand], PutObjectCommand],
          [boundedAdaptiveLaunchClient, 'sfn', [DescribeStateMachineCommand, StartExecutionCommand], SendTaskSuccessCommand],
          [boundedCompletionClient, 'db', [GetCommand, TransactWriteCommand], UpdateCommand],
          [boundedCompletionClient, 's3', [HeadObjectCommand, GetObjectCommand, PutObjectCommand], DeleteObjectCommand],
          [boundedCompletionClient, 'ecs', [DescribeTasksCommand], StopTaskCommand],
          [boundedCompletionClient, 'sfn', [SendTaskSuccessCommand], StartExecutionCommand],
          [boundedWatchdogClient, 'dynamodb', [GetCommand, ScanCommand, UpdateCommand, TransactWriteCommand], DeleteCommand],
          [boundedWatchdogClient, 'ecs', [ListTasksCommand, DescribeTasksCommand, StopTaskCommand], RunTaskCommand],
        ];
      `,
    },
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    minifyIdentifiers: true,
    write: false,
  });
  const module = {exports: {cases: [] as BoundaryCase[]}};
  new Function('require', 'module', 'exports', outputFiles[0].text)(
    createRequire(__filename), module, module.exports,
  );
  const signal = new AbortController().signal;
  const sends: unknown[] = [];
  const transport = {send: async (command: unknown, options: unknown) => {
    assert.deepEqual(options, {abortSignal: signal});
    sends.push(command);
    return command;
  }, config: {}};

  assert.equal(module.exports.cases.length, 9);
  for (const [wrap, service, allowed, Forbidden] of module.exports.cases) {
    sends.length = 0;
    const budget = {remaining: allowed.length, denied: false};
    const client = wrap(transport, service, signal, budget);
    // Unexpected SDK commands and lookalikes must fail before a transport call.
    await assert.rejects(() => client.send(new Forbidden({})), /SDK boundary refused/);
    const Fake = class GetCommand {};
    await assert.rejects(() => client.send(new Fake()), /SDK boundary refused/);
    assert.equal(sends.length, 0);
    for (const Allowed of allowed) {
      const command = new Allowed({});
      assert.equal(await client.send(command), command);
    }
    assert.equal(sends.length, allowed.length);
    assert.equal(budget.remaining, 0);
    await assert.rejects(() => client.send(new allowed[0]({})), /SDK boundary refused/);
    assert.equal(sends.length, allowed.length);
  }
});

type Command = new (input: object) => object;
type Transport = {send(command: unknown, options?: unknown): Promise<unknown>; config: object};
type BoundaryCase = [
  wrap: (transport: Transport, service: string, signal: AbortSignal,
    budget: {remaining: number; denied: boolean}) => Transport,
  service: string,
  allowed: Command[],
  forbidden: Command,
];
