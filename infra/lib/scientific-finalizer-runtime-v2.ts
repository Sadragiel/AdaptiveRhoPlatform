import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ECSClient } from '@aws-sdk/client-ecs';
import { S3Client } from '@aws-sdk/client-s3';
import { SFNClient, SendTaskSuccessCommand } from '@aws-sdk/client-sfn';
import { ScientificCampaignStoreV2 } from './scientific-campaign-store-v2.js';
import { ValidatorInvocationLedgerV2 } from './scientific-validator-ledger-v2.js';
import { createValidatorLambdaClientV2, validatorInvokePortV2 } from './scientific-validator-runtime-v2.js';
import { finalizerReadPortV2, finalizerObservePortV2 } from './scientific-finalizer-transports-v2.js';
import { makeScientificFinalizerHandlerV2 } from './scientific-finalizer-handler-v2.js';
import type { FinalizerHostScopeV2 } from './scientific-finalizer-recipient-v2.js';
import type { ValidatorPinV2 } from './scientific-validator-invocation-v2.js';

/** Concrete SDK composition, without environment defaults, launch permissions or
 * calls at construction. The deployment must supply reviewed immutable pins.
 * One runtime per Lambda environment; close on local host shutdown. */
export function createScientificFinalizerRuntimeV2(config:FinalizerHostScopeV2 & {
  account:string;pin:ValidatorPinV2;scopeHash:string;
}) {
  config=structuredClone(config);
  const arn=new RegExp(`^arn:aws:lambda:us-east-1:${config.account}:function:[A-Za-z0-9_-]{1,64}:[1-9][0-9]*$`);
  if(!/^[0-9]{12}$/.test(config.account)||!/^v2-[A-Za-z0-9][A-Za-z0-9._-]{0,123}$/.test(config.campaignId)
    ||[config.configurationHash,config.grantHash,config.scopeHash,config.pin.codeHash].some(h=>!/^sha256:[a-f0-9]{64}$/.test(h))
    ||!arn.test(config.functionArn)||!arn.test(config.pin.functionArn)||config.functionArn===config.pin.functionArn)
    throw new Error('invalid finalizer runtime configuration');
  const options={region:'us-east-1',maxAttempts:1,requestHandler:{connectionTimeout:2000,requestTimeout:5000}};
  // Only immutable, version-pinned S3 reads may retry once.  DynamoDB, ECS,
  // Lambda and Step Functions retain maxAttempts:1 because their calls either
  // mutate state or participate in one-shot durable fences.
  const readOptions={...options,maxAttempts:2};
  const dynamo=new DynamoDBClient(options),doc=DynamoDBDocumentClient.from(dynamo),ecs=new ECSClient(options);
  const s3=new S3Client(readOptions),sfn=new SFNClient(options),lambda=createValidatorLambdaClientV2();
  const table='adaptive-rho-dev-control-metadata';
  const handler=makeScientificFinalizerHandlerV2(config,{client:doc,table,
    store:new ScientificCampaignStoreV2(doc,table),ledger:new ValidatorInvocationLedgerV2(doc,table),
    readForSignal:signal=>finalizerReadPortV2(s3,config,signal),
    ports:{pin:config.pin,scopeHash:config.scopeHash,
      read:async()=>{throw new Error('invocation-scoped reader required');},
      observe:finalizerObservePortV2(ecs,config.account),invoke:validatorInvokePortV2(lambda),
      async sendSuccess(token,output,signal){
        signal.throwIfAborted();
        await sfn.send(new SendTaskSuccessCommand({taskToken:token,output}),{abortSignal:signal});
      }}});
  return {handler,close(){dynamo.destroy();ecs.destroy();s3.destroy();sfn.destroy();lambda.destroy();}};
}
