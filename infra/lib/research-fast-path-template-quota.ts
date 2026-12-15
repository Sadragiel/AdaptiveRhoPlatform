import assert from 'node:assert/strict';

const maximumResourcesPerTemplate = 500;

/** Map the campaign-owned versions eligible for Retain-only compaction. */
export function retainedScientificVersionFunctionName(logicalId:string){
 const family=/^ScientificV2Campaign(Validator|Finalizer|Controller|Observer|Dispatcher)Version[a-f0-9]+$/.exec(logicalId);
 assert(family,'unsupported retained Lambda version family');
 return 'adaptive-rho-dev-scientific-'+family[1].toLowerCase();
}

/** CloudFormation applies this limit to each template, including updates. */
export function assertResearchFastPathTemplateQuota(template:{Resources:Record<string,unknown>},additionalResources=0){
 assert(template.Resources&&typeof template.Resources==='object'&&!Array.isArray(template.Resources),'CloudFormation resources missing');
 assert(Number.isSafeInteger(additionalResources)&&additionalResources>=0,'invalid projected resource additions');
 const count=Object.keys(template.Resources).length+additionalResources;
 assert(count<=maximumResourcesPerTemplate,`CloudFormation template needs ${count} resources; maximum is ${maximumResourcesPerTemplate}`);
 return count;
}
