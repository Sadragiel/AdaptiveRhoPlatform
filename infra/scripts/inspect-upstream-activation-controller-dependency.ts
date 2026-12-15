/** READ ONLY. Captures the two CloudFormation views and proposed template for
 * the exact stopped upstream-activation change set. No mutation API exists. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentHash} from '../lib/cloud-worker-contract.js';
const root=resolve(__dirname,'../..'),directory=join(root,'artifacts/step14b','upstream-activation-controller-dependency-'+randomUUID()),
 stack='AdaptiveRhoPlatform-dev-ExecutionPlane',name='step14b-upstream-activation-37e1615054bd812be068a284e77c5426';
let calls=0,operation='local';mkdirSync(directory);
const read=(args:string[])=>{operation=args.slice(0,2).join(':');assert(['cloudformation:describe-change-set','cloudformation:get-template'].includes(operation));
 assert(++calls<=3);const raw=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{
  encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:32e6,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});return JSON.parse(raw);};
const scrub=(value:unknown)=>JSON.stringify(value,null,2).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>'),save=(file:string,value:unknown)=>writeFileSync(join(directory,file),scrub(value)+'\n',{flag:'wx'});
try{assert.equal(process.argv.length,2);const standard=read(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--no-include-property-values']);
 const detailed=read(['cloudformation','describe-change-set','--stack-name',stack,'--change-set-name',name,'--include-property-values']);
 const proposed=read(['cloudformation','get-template','--stack-name',stack,'--change-set-name',name,'--template-stage','Processed']);
 assert.equal(standard.ChangeSetId,detailed.ChangeSetId);assert.equal(standard.StackId,detailed.StackId);for(const view of [standard,detailed]){assert.equal(view.StackName,stack);assert.equal(view.Status,'CREATE_COMPLETE');assert.equal(view.ExecutionStatus,'AVAILABLE');assert(!view.NextToken);}
 save('standard.json',standard);save('detailed.json',detailed);save('proposed-template.json',proposed);
 const ids=['AdaptiveControllerWorkflow','ScientificV2FinalizerCompanion','ScientificV2LaunchWorkflow'],rows=(view:any)=>view.Changes.map((entry:any)=>entry.ResourceChange).filter((row:any)=>ids.includes(row.LogicalResourceId));
 const standardRows=rows(standard),detailedRows=rows(detailed);assert.equal(standardRows.length,0);assert.deepEqual(detailedRows.map((row:any)=>row.LogicalResourceId).sort(),ids.slice().sort());
 for(const row of detailedRows){assert.equal(row.ResourceType,'AWS::StepFunctions::StateMachine');assert.equal(row.Action,'Modify');assert.equal(row.Replacement,'False');assert.deepEqual(row.Scope,['Properties']);assert.equal(row.Details.length,1);
  const detail=row.Details[0];assert.deepEqual({Attribute:detail.Target.Attribute,Name:detail.Target.Name,Path:detail.Target.Path,RequiresRecreation:detail.Target.RequiresRecreation,AttributeChangeType:detail.Target.AttributeChangeType,
   Evaluation:detail.Evaluation,ChangeSource:detail.ChangeSource,CausingEntity:detail.CausingEntity},{Attribute:'Properties',Name:'Definition',Path:'/Properties/Definition',RequiresRecreation:'Never',AttributeChangeType:'Modify',Evaluation:'Static',ChangeSource:'DirectModification',CausingEntity:undefined});}
 const complete={schemaVersion:'14B.upstream-activation-scientific-workflow-dependency-diagnostic.1',observedAt:new Date().toISOString(),stack,name,
  changeSetId:standard.ChangeSetId,standardWorkflowRows:standardRows,detailedWorkflowRows:detailedRows,
  standardHash:contentHash(Buffer.from(JSON.stringify(standard))),detailedHash:contentHash(Buffer.from(JSON.stringify(detailed))),
  proposedTemplateHash:contentHash(Buffer.from(JSON.stringify(proposed.TemplateBody))),calls,awsWrites:0,executeAuthorized:false};
 save('complete.json',complete);console.log(JSON.stringify({status:'PASS_READ_ONLY_UPSTREAM_ACTIVATION_SCIENTIFIC_WORKFLOW_DEPENDENCY',directory:relative(root,directory).replaceAll('\\','/'),...complete}));
}catch(error:any){const failure={schemaVersion:'14B.upstream-activation-controller-dependency-stopped.1',observedAt:new Date().toISOString(),operation,calls,awsWrites:0,error:String(error?.stderr?.toString()||error?.message||error).replace(/\b\d{12}\b/g,'<ACCOUNT_ID>').slice(0,4000)};save('STOPPED.json',failure);console.error(JSON.stringify(failure));process.exitCode=1;}
