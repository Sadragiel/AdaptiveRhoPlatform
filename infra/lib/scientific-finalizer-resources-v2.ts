import {finalizerIamV2} from './scientific-finalizer-iam-v2.js';
import type {ValidatorPinV2} from './scientific-validator-invocation-v2.js';

export interface FinalizerDeploymentV2 {
 account:string;campaignId:string;configurationHash:string;scopeHash:string;pin:ValidatorPinV2;
 timeoutSeconds:number;
 code:{bucket:string;key:string;versionId:string;sha256Base64:string};
}

/** Add-only composition: never replace existing resources or stack settings. */
export function addFinalizerResourcesV2(template:Record<string,any>,input:FinalizerDeploymentV2) {
 const copy=structuredClone(template);
 if(!copy.Resources||typeof copy.Resources!=='object'||Array.isArray(copy.Resources))
  throw new Error('invalid baseline');
 const additions=finalizerResourcesV2(input);
 for(const id of Object.keys(additions))if(Object.hasOwn(copy.Resources,id))
  throw new Error('finalizer resource already exists');
 copy.Resources={...copy.Resources,...additions};
 return copy;
}
/** Add-only offline fragment. Caller must review timing/budget and real artifact
 * identity separately. No trigger, invocation permission or stack mutation. */
export function finalizerResourcesV2(input:FinalizerDeploymentV2) {
 const c=structuredClone(input);
 const policy=finalizerIamV2(c.account,c.campaignId,c.configurationHash,c.pin.functionArn);
 if([c.scopeHash,c.pin.codeHash].some(h=>!/^sha256:[a-f0-9]{64}$/.test(h))
  ||!Number.isSafeInteger(c.timeoutSeconds)||c.timeoutSeconds<1||c.timeoutSeconds>840
  ||c.code.bucket!==`cdk-hnb659fds-assets-${c.account}-us-east-1`
  ||!/^scientific-v2\/finalizer\/[a-f0-9]{64}\.zip$/.test(c.code.key)
  ||!c.code.versionId||c.code.versionId==='null'||c.code.versionId.length>1024||/[\x00-\x1f\x7f]/.test(c.code.versionId)
  ||!c.code.sha256Base64||Buffer.from(c.code.sha256Base64,'base64').length!==32
  ||Buffer.from(c.code.sha256Base64,'base64').toString('base64')!==c.code.sha256Base64)
  throw new Error('invalid immutable finalizer deployment input');
 if(c.code.key!==`scientific-v2/finalizer/${Buffer.from(c.code.sha256Base64,'base64').toString('hex')}.zip`)
  throw new Error('finalizer code key/hash mismatch');
 const pins=JSON.stringify({campaignId:c.campaignId,configurationHash:c.configurationHash,pin:c.pin,scopeHash:c.scopeHash});
 if(Buffer.byteLength('SCIENTIFIC_FINALIZER_PINS')+Buffer.byteLength(pins)>4096)throw new Error('finalizer environment too large');
 const log='/adaptive-rho/dev/scientific-v2/finalizer';
 return {
  ScientificV2FinalizerRole:{Type:'AWS::IAM::Role',Properties:{RoleName:'adaptive-rho-dev-scientific-finalizer',
   AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'lambda.amazonaws.com'},Action:'sts:AssumeRole'}]},
   Policies:[{PolicyName:'ScientificFinalizationOnly',PolicyDocument:policy}]}},
  ScientificV2FinalizerLog:{Type:'AWS::Logs::LogGroup',Properties:{LogGroupName:log,RetentionInDays:7}},
  ScientificV2FinalizerFunction:{Type:'AWS::Lambda::Function',DependsOn:['ScientificV2FinalizerLog'],Properties:{
   FunctionName:'adaptive-rho-dev-scientific-finalizer',Runtime:'nodejs22.x',Handler:'index.handler',Architectures:['x86_64'],
   Role:{'Fn::GetAtt':['ScientificV2FinalizerRole','Arn']},MemorySize:512,Timeout:c.timeoutSeconds,ReservedConcurrentExecutions:1,
   EphemeralStorage:{Size:512},LoggingConfig:{LogGroup:log,LogFormat:'Text'},
   Code:{S3Bucket:c.code.bucket,S3Key:c.code.key,S3ObjectVersion:c.code.versionId},
   Environment:{Variables:{SCIENTIFIC_FINALIZER_PINS:pins}}}},
  ScientificV2FinalizerVersion:{Type:'AWS::Lambda::Version',Properties:{FunctionName:{Ref:'ScientificV2FinalizerFunction'},CodeSha256:c.code.sha256Base64}},
 };
}
