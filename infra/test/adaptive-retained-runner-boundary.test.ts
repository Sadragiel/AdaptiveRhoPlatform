import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {resolve} from 'node:path';
const s=readFileSync(resolve(__dirname,'../scripts/deploy-adaptive-retained-hosts.ts'),'utf8');
test('retained runner permits only upload/create/execute writes, never active policies or workloads',()=>{
 const allowed=s.match(/const allowed=new Set\(\[([\s\S]*?)\]\);/)![1].match(/'[^']+'/g)!.map(v=>v.slice(1,-1));
 for(const op of allowed)assert(/:(get-|describe-|list-)/.test(op)||['sts:assume-role','ecr:batch-get-image','cloudformation:create-change-set','cloudformation:execute-change-set'].includes(op),op);
 assert(s.includes("if(operation==='cloudformation:create-change-set')assert.equal(mode,'prepare')"));
 assert(s.includes("if(operation==='cloudformation:execute-change-set')assert.equal(mode,'execute')"));
 assert(!s.includes('DeleteObjectCommand'));assert(!s.includes('UpdateFunctionConfigurationCommand'));
});
test('retained runner requires fresh gates, both views and durable no-replay fences before mutation',()=>{
 for(const marker of ["!existsSync(join(dir,'scope.json'))","!existsSync(join(dir,'execute-intent.json'))","IfNoneMatch:'*'",
  "save('upload-intent'","save('create-intent'","save('execute-intent'",'reviewAdaptiveRetainedViews(s,d,target)',
  "'--no-include-property-values'","'--include-property-values'",'preflight(env);assert(review())','idle(env);assert.equal(hash(template(stack,env)),scope.baselineHash)'])assert(s.includes(marker),marker);
 assert(s.indexOf("save('execute-intent'")<s.indexOf("cli(['cloudformation','execute-change-set'"));
 assert(s.includes("const denied=recent.filter"));assert(s.includes("assert.equal(denied.length,0"));
});
test('retained rights simulation separates non-resource-scoped log listing from log-group actions',()=>{
 const p=readFileSync(resolve(__dirname,'../scripts/preflight-adaptive-retained-rights.ts'),'utf8');
 assert(p.includes("add('logs-list','cfn','*',['logs:DescribeLogGroups'])"));
 assert(p.includes("add('task-read','cfn','*',['ecs:DescribeTaskDefinition'])"));
 const group=p.split('\n').find(v=>v.includes("add('logs-'+n"))!;assert(group);assert(!group.includes('logs:DescribeLogGroups'));
 assert(p.includes("s.Effect==='Deny'||s.NotAction"));assert(p.includes('cfnUsesCopiedCurrentPolicies:true'));
});
