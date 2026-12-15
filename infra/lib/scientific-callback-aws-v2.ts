import { SFNClient, SendTaskSuccessCommand } from '@aws-sdk/client-sfn';

/** Construction performs no AWS calls. Trusted coordinator only; never a worker. */
export function scientificCallbackAwsV2() {
  const client = new SFNClient({ region: 'us-east-1', maxAttempts: 1,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 10000 } });
  return {
    async sendSuccess(taskToken: string, output: string, signal: AbortSignal) {
      signal.throwIfAborted();
      try { await client.send(new SendTaskSuccessCommand({ taskToken, output }), { abortSignal: signal }); }
      catch { throw new Error('scientific callback transport unconfirmed'); }
    },
    close() { client.destroy(); }
  };
}
