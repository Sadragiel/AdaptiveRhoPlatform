import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {addScientificCompanionV2,scientificCompanionResourcesV2} from '../lib/scientific-companion-resources-v2.js';
const p=JSON.parse(readFileSync('../docs/aws/step14b-finalizer-deployment-proposal.json','utf8'));
const receipt=JSON.parse(readFileSync('../docs/aws/step14b-finalizer-envelope-deployment.json','utf8'));
const account='000000000000',scope={campaignId:p.campaign_id,configurationHash:p.configuration_hash,functionArn:receipt.function_arn_template.replace('<ACCOUNT_ID>',account)};
test('companion binds actual receipt version and declares STANDARD immutable revision, no trigger',()=>{
 assert.equal(receipt.version,'2');assert.equal(receipt.status,'UPDATE_COMPLETE');
 const r=scientificCompanionResourcesV2(account,scope);assert.equal(Object.keys(r).length,3);
 const machine=r.ScientificV2FinalizerCompanion.Properties;assert.equal(machine.StateMachineType,'STANDARD');
 assert.deepEqual(machine.LoggingConfiguration,{Level:'OFF',IncludeExecutionData:false});
 assert.deepEqual(r.ScientificV2FinalizerCompanionVersion.Properties.StateMachineRevisionId,{'Fn::GetAtt':['ScientificV2FinalizerCompanion','StateMachineRevisionId']});
 const statements=r.ScientificV2FinalizerCompanionRole.Properties.Policies[0].PolicyDocument.Statement;
 assert.deepEqual(statements.map(x=>x.Action),['dynamodb:ConditionCheckItem','dynamodb:PutItem','lambda:InvokeFunction']);
 assert.equal(statements[2].Resource,scope.functionArn);
 assert.deepEqual((statements[1].Condition as any)['ForAllValues:StringEquals']['dynamodb:LeadingKeys'],['SCIENTIFIC_CAMPAIGN#'+scope.campaignId]);
 assert.ok(!JSON.stringify(r).includes('states:StartExecution'));assert.ok(!JSON.stringify(r).includes('ecs:RunTask'));
});
test('composition preserves entire baseline and rejects duplicate or foreign scope',()=>{
 const b={Description:'preserve',Resources:{Original:{Type:'Test',Properties:{a:1}}}},snapshot=structuredClone(b);
 const next=addScientificCompanionV2(b,account,scope);assert.deepEqual(b,snapshot);assert.deepEqual(next.Resources.Original,b.Resources.Original);assert.equal(next.Description,b.Description);
 assert.throws(()=>addScientificCompanionV2(next,account,scope));
 assert.throws(()=>scientificCompanionResourcesV2(account,{...scope,functionArn:scope.functionArn.replace(/:2$/,':1')}));
 assert.throws(()=>scientificCompanionResourcesV2('111111111111',scope));
});
