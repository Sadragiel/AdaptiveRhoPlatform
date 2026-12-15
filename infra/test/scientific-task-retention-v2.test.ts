import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync,readdirSync} from 'node:fs';import {join,resolve} from 'node:path';
import {renewalTaskIds,retainRenewalTasks,reviewRetainedRenewalChanges,taskRuntimeConfiguration,assertTaskTemplateSubset} from '../lib/scientific-task-retention-v2.js';
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/step14b/campaign-renewal-10cccdf1c1d745549aefe8e6aacc9d56');
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'));
function fixture(){const before=read(join(root,'artifacts/step14b/iam-start-repair-06e368c8-53e9-4e09-ae5e-08c80504e157/ExecutionPlane.redacted.json')),source=read(join(dir,'deployment/ExecutionPlane.redacted.json')),after=retainRenewalTasks(source),old=read(join(dir,'deployment/scope.json')).reviews.ExecutionPlane;
 const file=readdirSync(join(dir,'deployment-retention')).find(n=>n.startsWith('previews-ExecutionPlane-'));assert(file);const views=read(join(dir,'deployment-retention',file));
 return {before,source,after,scope:{...old,modified:[...old.modified,...renewalTaskIds],retainedTasks:renewalTaskIds},views};}
test('Retain adds only twelve lifecycle attributes, preserves all runtime Properties',()=>{
 const {source,after}=fixture();for(const id of Object.keys(source.Resources)){if(renewalTaskIds.includes(id)){const {DeletionPolicy,UpdateReplacePolicy,...rest}=after.Resources[id];assert.equal(DeletionPolicy,'Retain');assert.equal(UpdateReplacePolicy,'Retain');assert.deepEqual(rest,source.Resources[id]);}else assert.deepEqual(after.Resources[id],source.Resources[id]);}
 assert.throws(()=>retainRenewalTasks(after));
});
test('both actual AWS preview shapes accepted only under explicit task extension',()=>{
 const f=fixture();for(const [kind,detailed]of [['normal',false],['detailed',true]] as const)reviewRetainedRenewalChanges(f.before,f.after,f.scope,f.views[kind],detailed);
});
test('definite replacement, changed task properties, foreign cause and missing retain rejected',()=>{
 for(const mutate of [(f:any)=>f.views.normal.Changes.find((c:any)=>c.ResourceChange.LogicalResourceId===renewalTaskIds[0]).ResourceChange.Replacement='True',
  (f:any)=>f.after.Resources[renewalTaskIds[0]].Properties.Cpu='2048',
  (f:any)=>f.views.normal.Changes.find((c:any)=>c.ResourceChange.LogicalResourceId===renewalTaskIds[0]).ResourceChange.Details[0].CausingEntity='ForeignRole.Arn',
  (f:any)=>delete f.after.Resources[renewalTaskIds[0]].UpdateReplacePolicy]){const f=fixture();mutate(f);assert.throws(()=>reviewRetainedRenewalChanges(f.before,f.after,f.scope,f.views.normal));}
});
test('runtime comparison excludes revision metadata, not command/role/image changes',()=>{
 const a={taskDefinitionArn:'old',revision:1,status:'ACTIVE',registeredBy:'before',cpu:'1024',containerDefinitions:[{image:'pinned',command:['run']}]};
 assert.deepEqual(taskRuntimeConfiguration(a),taskRuntimeConfiguration({...a,taskDefinitionArn:'new',revision:2}));assert.notDeepEqual(taskRuntimeConfiguration(a),taskRuntimeConfiguration({...a,cpu:'2048'}));
 assertTaskTemplateSubset({Cpu:'1024',ContainerDefinitions:[{Image:'pinned',Command:['run']}]},a);assert.throws(()=>assertTaskTemplateSubset({Cpu:'2048'},a));
});
