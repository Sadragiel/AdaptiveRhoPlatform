import assert from 'node:assert/strict';
import {scientificStagesV2, type ScientificStageV2} from './scientific-work-contract-v2.js';
import {scientificWorkerIamV2} from './scientific-worker-iam-v2.js';

const stagePolicySids = [
  'ReadPinnedStageAndAncestors',
  'PublishOwnStageOnly',
  'InspectOneCampaignAndOwnClaims',
  'WriteOwnClaimsOnly',
];

const logicalId = (stage: ScientificStageV2) =>
  `ScientificV2${stage[0].toUpperCase()}${stage.slice(1)}Role`;

/**
 * Rebind the six existing ECS task roles to one campaign/configuration.
 * Role identity, trust and every non-campaign statement remain byte-for-byte
 * unchanged. The execution role's independently reviewed DP statement is
 * deliberately preserved.
 */
export function renewScientificWorkerIam(
  template: any,
  account: string,
  campaign: string,
  configuration: string,
) {
  const next = structuredClone(template);
  const documentByLogicalId: Record<string, any> = {};
  const modifiedLogicalIds: string[] = [];

  for (const stage of scientificStagesV2) {
    const id = logicalId(stage);
    const resource = next?.Resources?.[id];
    assert.equal(resource?.Type, 'AWS::IAM::Role', `missing worker role: ${id}`);
    const policies = resource.Properties?.Policies;
    assert(Array.isArray(policies), `missing worker inline policies: ${id}`);
    const matches = policies.filter((value: any) => value?.PolicyName === 'ScientificCampaignStageOnly');
    assert.equal(matches.length, 1, `ambiguous worker campaign policy: ${id}`);
    const current = matches[0].PolicyDocument;
    assert.equal(current?.Version, '2012-10-17', `worker policy version changed: ${id}`);
    assert(Array.isArray(current.Statement), `worker statements missing: ${id}`);

    const campaignStatements = current.Statement.filter((value: any) => stagePolicySids.includes(value?.Sid));
    assert.deepEqual(campaignStatements.map((value: any) => value.Sid), stagePolicySids,
      `worker campaign statements changed: ${id}`);
    const preserved = structuredClone(current.Statement.filter((value: any) => !stagePolicySids.includes(value?.Sid)));
    if (stage === 'execution') {
      assert.equal(preserved.length, 1, 'execution DP policy statement missing or ambiguous');
      const dp = preserved[0];
      assert.equal(dp?.Sid, 'ScientificCampaignPointsOnly', 'unexpected execution DP statement');
      const keys = dp?.Condition?.['ForAllValues:StringLike']?.['dynamodb:LeadingKeys'];
      assert(Array.isArray(keys) && keys.length === 1, 'invalid execution DP campaign scope');
      const split = /^v2-[A-Za-z0-9._-]+(\|\*\|dp-shared-14A\.1\|[a-f0-9]{40}\|[a-f0-9]{64})$/.exec(keys[0]);
      assert(split, 'invalid execution DP campaign binding');
      keys[0] = campaign + split[1];
    }
    else assert.equal(preserved.length, 0, `unexpected non-campaign worker statement: ${id}`);

    const generated = scientificWorkerIamV2(account, campaign, configuration, stage);
    assert.equal(resource.Properties.RoleName, generated.RoleName, `worker role identity changed: ${id}`);
    assert.deepEqual(resource.Properties.AssumeRolePolicyDocument, generated.AssumeRolePolicyDocument,
      `worker role trust changed: ${id}`);
    const document = {
      Version: '2012-10-17',
      Statement: [...structuredClone(generated.PolicyDocument.Statement), ...preserved],
    };
    matches[0].PolicyDocument = document;
    documentByLogicalId[id] = structuredClone(document);
    modifiedLogicalIds.push(id);
  }

  return {template: next, modifiedLogicalIds, documentByLogicalId};
}

export const scientificWorkerIamLogicalIds = Object.freeze(
  scientificStagesV2.map(logicalId),
);
