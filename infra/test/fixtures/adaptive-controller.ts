import {fixture,hash,h} from './adaptive-result.js';
import type {AdaptiveControllerScope} from '../../lib/adaptive-controller-scope.js';
export async function controllerFixture(){
 const f=await fixture(),account='0'.repeat(12);
 const scope:AdaptiveControllerScope={schemaVersion:'14B.adaptive-controller-scope.1',campaign:f.d.campaign,grantHash:h('c'),initialSessionHash:h('e'),
  runtime:f.d.runtime,runtimeInventoryHash:h('d'),sourceBundleHash:hash(JSON.parse(f.input.toString())),sourceExperimentId:f.d.experimentId,configurationHash:f.d.configurationHash,
  functionArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-controller:1`,functionVersion:'1',
  executionArn:`arn:aws:states:us-east-1:${account}:execution:adaptive-rho-dev-adaptive-controller:local-test`,maximumSamples:16,progressIntervalMilliseconds:1000,
  deadline:2000,maximumTicks:8,maximumStarts:4,maximumWorkers:2,cost:{evidenceHash:h('f'),fixedMicroUsd:100,perTickMicroUsd:10,perStartMicroUsd:100,maximumMicroUsd:10000}};
 const plan={SchemaVersion:'14B.epoch-plan.2',CampaignId:scope.campaign,Parameters:{EpochId:'initial',ExperimentId:scope.sourceExperimentId,
  ConfigurationHash:scope.configurationHash,ExecutionProfileHash:h('b'),DistinguishedBits:3,WorkerCount:1},LogicalPartitions:2,
  MaximumTotalStarts:4,MaximumConcurrentWorkers:2,DeadlineUnixSeconds:2000};
 const state={SchemaVersion:'14B.adaptive-session.2',Revision:0,LastEstimatedCostUsd:0,Cancelled:false,
  Campaign:{Boundary:{Plan:plan,Pending:null,Stopped:false},Closures:[],Starts:[],MaximumReservedMicroUsd:10000,PerStartReserveMicroUsd:100},Tasks:[]};
 return {f,scope,plan,state,scopeHash:hash(scope),context:{invokedFunctionArn:scope.functionArn,functionVersion:'1',awsRequestId:'00000000-0000-0000-0000-000000000001'},
  event:{schemaVersion:'14B.adaptive-tick-request.1',executionArn:scope.executionArn,sequence:0}};
}
