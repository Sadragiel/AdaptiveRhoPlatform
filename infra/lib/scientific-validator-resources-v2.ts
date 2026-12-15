import {scientificStagesV2,scientificWorkKeyV2} from './scientific-work-contract-v2.js';

export interface ValidatorDeploymentV2 {
 account:string;campaignId:string;configurationHash:string;scopeHash:string;
 imageDigest:string;timeoutSeconds:number;
}
/** Offline, add-only validator. No event source, invocation grant or funding.
 * Timeout is a deployment ceiling, NOT measured latency or budget approval.
 * Deploy first and inspect the real numeric version before pinning finalizer.
 */
export function validatorResourcesV2(input:ValidatorDeploymentV2) {
 const c=structuredClone(input);
 if(!/^[0-9]{12}$/.test(c.account)
  ||[c.configurationHash,c.scopeHash,c.imageDigest].some(h=>!/^sha256:[a-f0-9]{64}$/.test(h))
  ||!Number.isSafeInteger(c.timeoutSeconds)||c.timeoutSeconds<1||c.timeoutSeconds>600)
  throw new Error('invalid validator deployment scope');
 const bucket=`adaptive-rho-dev-artifacts-${c.account}-us-east-1`;
 const prefixes=scientificStagesV2.map(s=>scientificWorkKeyV2(c.campaignId,c.configurationHash,s));
 const log='/adaptive-rho/dev/scientific-v2/validator';
 const name='adaptive-rho-dev-scientific-validator';
 const region={StringEquals:{'aws:RequestedRegion':'us-east-1'}};
 return {
  ScientificV2ValidatorRole:{Type:'AWS::IAM::Role',Properties:{RoleName:name,
   AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'}]},
   Policies:[{PolicyName:'ReadOnlyScientificValidation',PolicyDocument:{Version:'2012-10-17',Statement:[
    {Sid:'ReadVersionedCampaignArtifacts',Effect:'Allow',Action:['s3:GetObjectVersion'],Resource:prefixes.map(p=>`arn:aws:s3:::${bucket}/${p}/*`)},
    {Sid:'WriteOwnLogs',Effect:'Allow',Action:['logs:CreateLogStream','logs:PutLogEvents'],
     Resource:`arn:aws:logs:us-east-1:${c.account}:log-group:${log}:log-stream:*`,Condition:region},
   ]}}]}},
  ScientificV2ValidatorLog:{Type:'AWS::Logs::LogGroup',Properties:{LogGroupName:log,RetentionInDays:7}},
  ScientificV2ValidatorFunction:{Type:'AWS::Lambda::Function',DependsOn:['ScientificV2ValidatorLog'],Properties:{
   FunctionName:name,PackageType:'Image',Architectures:['x86_64'],Role:{'Fn::GetAtt':['ScientificV2ValidatorRole','Arn']},
   Code:{ImageUri:`${c.account}.dkr.ecr.us-east-1.amazonaws.com/adaptive-rho-dev-workers@${c.imageDigest}`},
   MemorySize:2048,Timeout:c.timeoutSeconds,ReservedConcurrentExecutions:1,EphemeralStorage:{Size:512},
   LoggingConfig:{LogGroup:log,LogFormat:'Text'},
   Environment:{Variables:{VALIDATOR_SCOPE_HASH:c.scopeHash,VALIDATOR_CODE_HASH:c.imageDigest,
    VALIDATOR_BUCKET:bucket,VALIDATOR_BUCKET_OWNER:c.account}}}},
  ScientificV2ValidatorVersion:{Type:'AWS::Lambda::Version',Properties:{FunctionName:{Ref:'ScientificV2ValidatorFunction'},
   Description:`${c.imageDigest};${c.scopeHash};timeout=${c.timeoutSeconds}`}},
 };
}

/** Refuse collisions rather than overwriting existing stack resources. */
export function addValidatorResourcesV2(template:Record<string,any>,input:ValidatorDeploymentV2) {
 const copy=structuredClone(template);
 if(!copy.Resources||typeof copy.Resources!=='object'||Array.isArray(copy.Resources))throw new Error('invalid baseline');
 const additions=validatorResourcesV2(input);
 for(const id of Object.keys(additions))if(Object.hasOwn(copy.Resources,id))throw new Error('validator resource already exists');
 copy.Resources={...copy.Resources,...additions};
 return copy;
}
