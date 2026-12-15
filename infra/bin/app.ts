#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { AdaptiveRhoControlPlaneStack } from '../lib/control-plane-stack.js';

const app = new cdk.App();
const environmentName = String(app.node.tryGetContext('environment') ?? 'dev');
if (!['dev', 'staging'].includes(environmentName)) throw new Error('environment must be dev or staging');
const account = process.env.CDK_DEFAULT_ACCOUNT;
const scientificFlag = app.node.tryGetContext('scientificV2');
if (scientificFlag !== undefined && ![true, false, 'true', 'false'].includes(scientificFlag)) throw new Error('scientificV2 must be true or false');
const region = process.env.CDK_DEFAULT_REGION ?? process.env.AWS_REGION ?? 'us-east-1';
if (!account) throw new Error('CDK_DEFAULT_ACCOUNT is required; synth through an authenticated AWS profile');
if (region !== 'us-east-1') throw new Error(`Refusing target region ${region}; approved region is us-east-1`);

new AdaptiveRhoControlPlaneStack(app, `AdaptiveRhoPlatform-${environmentName}-ControlPlane`, {
  env: { account, region },
  environmentName: environmentName as 'dev' | 'staging',
  scientificV2: scientificFlag === true || scientificFlag === 'true',
  description: `Adaptive Rho Platform ${environmentName} serverless control plane (Step 13)`
});
