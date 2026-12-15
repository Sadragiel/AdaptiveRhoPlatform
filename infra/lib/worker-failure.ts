// Closed vocabulary only: never forward exception messages, stacks or SDK bodies.
const codes = new Set(['AccessDeniedException', 'AccessDenied', 'ValidationException',
  'TransactionCanceledException', 'ConditionalCheckFailedException', 'NoSuchKey',
  'NoSuchVersion', 'CredentialsProviderError', 'TimeoutError', 'AbortError',
  'ENOENT', 'EACCES', 'ENOSPC']);
export class BoundedProcessError extends Error {
  constructor(public readonly reason: 'exit' | 'spawn' | 'timeout' | 'cancelled' | 'output-limit' | 'credentials',
    public readonly exitCode?: number, public readonly signal?: string,
    public readonly childException?: string) { super('bounded scientific process failed'); }
}
const signals = new Set(['SIGABRT', 'SIGKILL', 'SIGTERM', 'SIGSEGV', 'SIGILL', 'SIGBUS', 'SIGFPE']);
const childExceptions = new Set(['System.IO.IOException', 'System.UnauthorizedAccessException',
  'System.InvalidOperationException', 'System.OperationCanceledException', 'System.Threading.Tasks.TaskCanceledException',
  'System.OutOfMemoryException', 'System.IO.InvalidDataException', 'System.Net.Http.HttpRequestException',
  'Amazon.Runtime.AmazonClientException', 'Amazon.Runtime.AmazonServiceException', 'Amazon.DynamoDBv2.AmazonDynamoDBException',
  'Amazon.DynamoDBv2.Model.ResourceNotFoundException', 'Amazon.DynamoDBv2.Model.ProvisionedThroughputExceededException']);
export function classifyChildException(stderrPrefix: string): string | undefined {
  const type = /^Unhandled exception\. ([A-Za-z0-9_.]+):/m.exec(stderrPrefix)?.[1];
  return type && childExceptions.has(type) ? type : undefined;
}
export function safeFailureDetails(error: unknown): { code: string; exitCode?: number; signal?: string; childException?: string } {
  if (error instanceof BoundedProcessError) return { code: `process-${error.reason}`,
    ...(Number.isInteger(error.exitCode) && error.exitCode! >= 0 && error.exitCode! <= 255 ? { exitCode: error.exitCode } : {}),
    ...(error.signal && signals.has(error.signal) ? { signal: error.signal } : {}),
    ...(error.childException && childExceptions.has(error.childException) ? { childException: error.childException } : {}) };
  if (error && typeof error === 'object') {
    const e = error as { name?: unknown; code?: unknown };
    for (const value of [e.name, e.code]) if (typeof value === 'string' && codes.has(value)) return { code: value };
  }
  return { code: 'unclassified' };
}
