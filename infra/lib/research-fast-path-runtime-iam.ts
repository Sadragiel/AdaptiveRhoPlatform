import assert from 'node:assert/strict';

type ExpectedRuntimePolicies = {
  controllerParts:{Version:string;Statement:any[]}[];
  dispatcher:{Version:string;Statement:any[]};
  observer:{Version:string;Statement:any[]};
  observerWorkflow:{Version:string;Statement:any[]};
  launchWorkflow:{Version:string;Statement:any[]};
};

/**
 * Fail the paid-run preflight when the active scientific hosts were rebound to
 * a new campaign but their runtime IAM was not. This compares the complete
 * policy documents; it does not broaden or repair permissions.
 */
export function assertResearchFastPathRuntimeIam(template:any,expected:ExpectedRuntimePolicies){
 const resources=template?.Resources;assert(resources,'CloudFormation resources missing');
 const inline=(logicalId:string,policyName:string)=>{
  const policies=resources[logicalId]?.Properties?.Policies;
  assert(Array.isArray(policies),`inline policies missing: ${logicalId}`);
  const matches=policies.filter((row:any)=>row.PolicyName===policyName);
  assert.equal(matches.length,1,`runtime policy missing/duplicated: ${logicalId}/${policyName}`);
  return matches[0].PolicyDocument;
 };
 assert.deepEqual(inline('ScientificV2DispatcherRole','ScopedScientificObservation'),expected.dispatcher,
  'dispatcher runtime IAM is not bound to the exact campaign/profile');
 assert.deepEqual(inline('ScientificV2ObserverRole','ScopedScientificObservation'),expected.observer,
  'observer runtime IAM is not bound to the exact campaign/profile');
 assert.deepEqual(inline('ScientificV2ObserverWorkflowRole','InvokePinnedObserver'),expected.observerWorkflow,
  'observer workflow IAM is not bound to the exact qualified function');
 assert.deepEqual(inline('ScientificV2LaunchWorkflowRole','BoundedScientificLaunch'),expected.launchWorkflow,
  'launch workflow IAM is not bound to the exact qualified function');
 assert.equal(expected.controllerParts.length,2,'exact controller policy split required');
 assert.deepEqual(resources.ScientificV2ControllerPolicyA?.Properties?.PolicyDocument,expected.controllerParts[0],
  'controller policy A is not bound to the exact campaign/profile');
 assert.deepEqual(resources.ScientificV2ControllerPolicyB?.Properties?.PolicyDocument,expected.controllerParts[1],
  'controller policy B is not bound to the exact campaign/profile');
 return {verified:[
  'ScientificV2DispatcherRole/ScopedScientificObservation',
  'ScientificV2ObserverRole/ScopedScientificObservation',
  'ScientificV2ObserverWorkflowRole/InvokePinnedObserver',
  'ScientificV2LaunchWorkflowRole/BoundedScientificLaunch',
  'ScientificV2ControllerPolicyA',
  'ScientificV2ControllerPolicyB',
 ]};
}
