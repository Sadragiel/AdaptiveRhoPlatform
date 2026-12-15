import assert from 'node:assert/strict';

type DeploymentPlan = {beforeTemplateHash:string;afterTemplateHash:string};
type DeploymentReceipt = {stage:string;templateHash:string};

/** A post-static JIT deploy must descend from the verified scientific suffix.
 * The historical order, with the scientific suffix deployed last, is valid
 * when its exact reviewed hash is still live. */
export function assertInitialExecutionTemplateChain(
 liveHash:string,scientificSuffixHash:string,postStatic:()=>{corePlan:DeploymentPlan;coreReceipt:DeploymentReceipt;launchPlan:DeploymentPlan;launchReceipt:DeploymentReceipt},
){
 if(liveHash===scientificSuffixHash)return;
 const {corePlan,coreReceipt,launchPlan,launchReceipt}=postStatic();
 assert(['adaptive-core','adaptive-core-recovery'].includes(coreReceipt.stage),'unexpected adaptive core stage');
 assert.equal(launchReceipt.stage,'adaptive-launch');
 assert.equal(corePlan.beforeTemplateHash,scientificSuffixHash,'adaptive core baseline differs from the scientific suffix');
 assert.equal(corePlan.afterTemplateHash,coreReceipt.templateHash,'adaptive core completion differs from its reviewed template');
 assert.equal(launchPlan.beforeTemplateHash,coreReceipt.templateHash,'adaptive launch did not descend from the verified core');
 assert.equal(launchPlan.afterTemplateHash,launchReceipt.templateHash,'adaptive launch completion differs from its reviewed template');
 assert.equal(liveHash,launchReceipt.templateHash,'live execution template differs from the verified deployment chain');
}
