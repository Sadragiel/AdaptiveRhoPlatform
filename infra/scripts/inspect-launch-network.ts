/** Read-only Group A network inventory using reviewed stack-derived IDs. */
import {readFileSync,writeFileSync} from 'node:fs';import {resolve,join,relative} from 'node:path';import {execFileSync} from 'node:child_process';import assert from 'node:assert/strict';
const root=resolve(__dirname,'../..');let operation='local',dir='',account='';
const save=(file:string,v:unknown)=>writeFileSync(join(dir,file),JSON.stringify(v,null,2).replaceAll(account,'<ACCOUNT_ID>'),{flag:'wx'});
function read(args:string[]){operation=args.slice(0,2).join(':');return JSON.parse(execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--no-cli-pager','--output','json'],{encoding:'utf8',timeout:30000,maxBuffer:4e6,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}));}
try{
 assert.equal(process.argv.length,4);account=process.argv[2];assert.match(account,/^[0-9]{12}$/);dir=resolve(root,process.argv[3]);assert(!relative(join(root,'artifacts/step14b'),dir).startsWith('..'));
 const summary=JSON.parse(readFileSync(join(dir,'ExecutionPlane-summary.redacted.json'),'utf8'));
 const vpc=summary.parameters.find((p:any)=>p.ParameterKey==='ExistingVpcId').ParameterValue;
 const subnets:string[]=summary.parameters.find((p:any)=>p.ParameterKey==='ReviewedPublicSubnets').ParameterValue.split(',');
 const sg=summary.outputs.find((p:any)=>p.OutputKey==='WorkerSecurityGroupId').OutputValue;
 assert.match(vpc,/^vpc-[a-f0-9]+$/);assert.match(sg,/^sg-[a-f0-9]+$/);assert.equal(subnets.length,2);subnets.forEach(id=>assert.match(id,/^subnet-[a-f0-9]+$/));
 const s=read(['ec2','describe-subnets','--subnet-ids',...subnets]);save('network-subnets.json',s);assert.equal(s.Subnets.length,2);assert(s.Subnets.every((x:any)=>x.VpcId===vpc&&x.OwnerId===account&&x.State==='available'));
 const g=read(['ec2','describe-security-groups','--group-ids',sg]);save('network-security-group.json',g);assert.equal(g.SecurityGroups[0].VpcId,vpc);assert.equal(g.SecurityGroups[0].OwnerId,account);
 const routes=read(['ec2','describe-route-tables','--filters',`Name=vpc-id,Values=${vpc}`]);save('network-routes.json',routes);
 const acls=read(['ec2','describe-network-acls','--filters',`Name=vpc-id,Values=${vpc}`]);save('network-acls.json',acls);
 const internet=read(['ec2','describe-internet-gateways','--filters',`Name=attachment.vpc-id,Values=${vpc}`]);save('network-internet-gateways.json',internet);
 const selected=subnets.map(id=>{const table=routes.RouteTables.find((t:any)=>t.Associations.some((a:any)=>a.SubnetId===id))??routes.RouteTables.find((t:any)=>t.Associations.some((a:any)=>a.Main));assert(table);const route=table.Routes.find((r:any)=>r.DestinationCidrBlock==='0.0.0.0/0'&&r.State==='active'&&r.GatewayId?.startsWith('igw-'));assert(route);assert(internet.InternetGateways.some((g:any)=>g.InternetGatewayId===route.GatewayId));return {subnet:id,routeTable:table.RouteTableId,activeInternetRoute:true};});
 const review={checkedAt:new Date().toISOString(),readOnly:true,selected,securityGroup:sg,ingressRules:g.SecurityGroups[0].IpPermissions.length,egressRules:g.SecurityGroups[0].IpPermissionsEgress,acls:acls.NetworkAcls.map((a:any)=>({id:a.NetworkAclId,default:a.IsDefault,entries:a.Entries})),connectivityTested:false};save('network-review.json',review);console.log(JSON.stringify({networkInventoryComplete:true,subnets:2,activeInternetRoutes:true,ingressRules:review.ingressRules,connectivityTested:false}));
}catch(e:any){const result={operation,error:e?.stderr?.toString()||e.message,stopped:true};if(dir)save('NETWORK-STOPPED.json',result);console.error(JSON.stringify(result).replaceAll(account,'<ACCOUNT_ID>'));process.exitCode=1;}
