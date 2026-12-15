import { scientificStagesV2, ScientificStageV2, scientificWorkKeyV2 } from './scientific-work-contract-v2.js';

/** Offline draft only. Not wired into a stack or deployment entry point.
 * One role per stage, pinned to the reviewed campaign and configuration. */
export function scientificWorkerIamV2(account: string, campaign: string, configuration: string, stage: ScientificStageV2) {
  if (!/^[0-9]{12}$/.test(account) || /[\r\n]/.test(account + campaign + configuration)) throw new Error('invalid scope');
  const own = scientificWorkKeyV2(campaign, configuration, stage);
  const bucket = `arn:aws:s3:::adaptive-rho-dev-artifacts-${account}-us-east-1`;
  const predecessors = scientificStagesV2.slice(0, scientificStagesV2.indexOf(stage));
  const objectPaths = (prefix: string) => [`${bucket}/${prefix}/manifest.json`, `${bucket}/${prefix}/objects/*`];
  const region = { StringEquals: { 'aws:RequestedRegion': 'us-east-1' } };
  return {
    RoleName: `adaptive-rho-dev-scientific-${stage}-v2`,
    AssumeRolePolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow',
      Principal: { Service: 'ecs-tasks.amazonaws.com' }, Action: 'sts:AssumeRole', Condition: {
        StringEquals: { 'aws:SourceAccount': account },
        ArnLike: { 'aws:SourceArn': `arn:aws:ecs:us-east-1:${account}:*` }
      } }] },
    PolicyDocument: { Version: '2012-10-17', Statement: [
      { Sid: 'ReadPinnedStageAndAncestors', Effect: 'Allow', Action: ['s3:GetObjectVersion'],
        Resource: [...predecessors.flatMap(s => objectPaths(scientificWorkKeyV2(campaign, configuration, s))),
          ...objectPaths(own), `${bucket}/${own}/settings/*`], Condition: region },
      { Sid: 'PublishOwnStageOnly', Effect: 'Allow', Action: ['s3:PutObject'], Resource: objectPaths(own), Condition: region },
      { Sid: 'InspectOneCampaignAndOwnClaims', Effect: 'Allow',
        Action: ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem'],
        Resource: [`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`],
        Condition: { ...region, 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': [`SCIENTIFIC_CAMPAIGN#${campaign}`, `SCIENTIFIC_WORKER_CLAIM#${campaign}#${stage}`] },
          Null: { 'dynamodb:LeadingKeys': 'false' } } },
      { Sid: 'WriteOwnClaimsOnly', Effect: 'Allow', Action: ['dynamodb:PutItem'],
        Resource: [`arn:aws:dynamodb:us-east-1:${account}:table/adaptive-rho-dev-control-metadata`],
        Condition: { ...region, 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': [`SCIENTIFIC_WORKER_CLAIM#${campaign}#${stage}`] },
          Null: { 'dynamodb:LeadingKeys': 'false' } } }
    ] }
  };
}
