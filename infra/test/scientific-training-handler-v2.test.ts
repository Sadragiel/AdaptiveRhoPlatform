import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scientificTrainingHandlerV2, scientificSelectionHandlerV2, scientificEvaluationHandlerV2 } from '../lib/scientific-training-handler-v2.js';

test('training runtime refuses relative executables and unbounded time', () => {
  assert.throws(() => scientificTrainingHandlerV2({ python: 'python', pythonSource: '/source', timeoutMilliseconds: 1 }, 'test'));
  assert.throws(() => scientificTrainingHandlerV2({ python: process.execPath, pythonSource: process.cwd(), timeoutMilliseconds: 600001 }, 'test'));
});
test('evaluation runtime refuses invalid paths and observes cancellation', async () => {
  assert.throws(() => scientificEvaluationHandlerV2({ python: 'python', pythonSource: '/source', timeoutMilliseconds: 1 }, 'test'));
  const handler = scientificEvaluationHandlerV2({ python: process.execPath, pythonSource: process.cwd(), timeoutMilliseconds: 100 }, 'test');
  await assert.rejects(handler('nonexistent', AbortSignal.abort(), 'nonexistent'));
});
test('selection runtime refuses invalid paths and observes initial cancellation', async () => {
  assert.throws(() => scientificSelectionHandlerV2({ python: 'python', pythonSource: '/source', timeoutMilliseconds: 1 }, 'test'));
  const handler = scientificSelectionHandlerV2({ python: process.execPath, pythonSource: process.cwd(), timeoutMilliseconds: 100 }, 'test');
  await assert.rejects(handler('nonexistent', AbortSignal.abort(), 'nonexistent'));
});
test('training handler observes cancellation before filesystem or process access', async () => {
  const handler = scientificTrainingHandlerV2({ python: process.execPath, pythonSource: process.cwd(), timeoutMilliseconds: 100 }, 'test');
  await assert.rejects(handler('nonexistent', AbortSignal.abort(), 'nonexistent'));
});
