/** Read-only reconciliation of an interrupted qualified IAM renewal followed
 * by only the not-yet-attempted policy calls. The pending mutation is never
 * resent; it must already have the exact approved live document. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,openSync,readFileSync,readdirSync,statSync,writeSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {parseResearchFastPathQualifiedPacket} from '../lib/research-fast-path-qualified-packet.js';

const [packetRelative,...extra]=process.argv.slice(2);assert.equal(extra.length,0);
const root=resolve(__dirname,'../..'),within=(p:string)=>{const x=resolve(root,p);assert(x.startsWith(root+sep));return x;};
const packetBytes=readFileSync(within(packetRelative)),sha=(v:Uint8Array|string)=>'sha256:'+createHash('sha256').update(v).digest('hex');
const packetHash=sha(packetBytes),packet=parseResearchFastPathQualifiedPacket(JSON.parse(packetBytes.toString('utf8'))),account=packet.context.account;
assert.equal(process.env.RESEARCH_FAST_PATH_ACCOUNT,account);assert.equal(process.env.RESEARCH_FAST_PATH_APPROVED_PACKET_HASH,packetHash);
const matrix=JSON.parse(readFileSync(within(packet.artifacts.iamMatrix.path),'utf8')),qualificationRoot=dirname(dirname(within(packet.artifacts.iamMatrix.path)));
const definitions=[['AdaptiveRhoScientificCampaignOperatorDev','operator'],['AdaptiveRhoPlatformCampaignRenewalReadOnly','renewalReadOnly'],['AdaptiveRhoPlatformCampaignRenewalPublication','renewalPublication'],['AdaptiveRhoPlatformAdaptiveBaselineReadOnly','adaptiveBaselineReadOnly']] as const;
const hydrate=(v:unknown)=>JSON.parse(JSON.stringify(v).replaceAll('<ACCOUNT_ID>',account)),redact=(v:unknown)=>JSON.parse(JSON.stringify(v).replaceAll(account,'<ACCOUNT_ID>'));
const cli=(args:string[])=>{const text=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:32e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}}).trim();return text?JSON.parse(text):{};};
const readCli=(args:string[])=>{const text=execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:32e6,env:{...process.env,AWS_MAX_ATTEMPTS:'2'}}).trim();return text?JSON.parse(text):{};};
const out=resolve(root,'artifacts/research-fast-path/20261009-simplified-path',`qualified-e2e-${packet.context.campaignId}`,'managed-iam');assert(existsSync(out));
const save=(name:string,value:unknown)=>{const p=join(out,name);assert(!existsSync(p),`record exists: ${name}`);const body=JSON.stringify(redact(value),null,2)+'\n',fd=openSync(p,'wx',0o600);try{writeSync(fd,body);fsyncSync(fd);}finally{closeSync(fd);}return sha(body);};
const live=(name:string)=>{const arn=`arn:aws:iam::${account}:policy/${name}`,meta=readCli(['iam','get-policy','--policy-arn',arn]).Policy,document=readCli(['iam','get-policy-version','--policy-arn',arn,'--version-id',meta.DefaultVersionId]).PolicyVersion.Document;return{arn,meta,document};};

const baselineCandidates=readdirSync(qualificationRoot).map(name=>join(qualificationRoot,name)).filter(path=>statSync(path).isDirectory()&&/live-policy-baseline(?:-|$)/.test(path));
const exactBaseline=(name:string,current:unknown)=>{const path=baselineCandidates.find(candidate=>{const file=join(candidate,`${name}.before.redacted.json`);return existsSync(file)&&JSON.stringify(hydrate(JSON.parse(readFileSync(file,'utf8'))))===JSON.stringify(current);});assert(path,`no immutable baseline matches current ${name}`);return hydrate(JSON.parse(readFileSync(join(path,`${name}.before.redacted.json`),'utf8')));};
let writes=readdirSync(out).filter(name=>/\.(delete|create)\.ack\.json$/.test(name)).length;
for(const [index,[name,key]] of definitions.entries()){
 const after=matrix[key];assert(after);const createIntent=join(out,`${name}.create.intent.json`),createAck=join(out,`${name}.create.ack.json`),
  deleteIntent=join(out,`${name}.delete.intent.json`),deleteAck=join(out,`${name}.delete.ack.json`),current=live(name);
 if(existsSync(createAck)){assert.deepEqual(current.document,after,`${name} completed document drift`);continue;}
 if(existsSync(createIntent)){assert.deepEqual(current.document,after,`${name} pending call lacks exact applied readback`);
  save(`${name}.create.ack.json`,{operation:'CreatePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,versionId:current.meta.DefaultVersionId,afterSha256:sha(Buffer.from(JSON.stringify(after))),exactReadback:true,reconciledWithoutRetry:true,awsWrites:writes,at:new Date().toISOString()});continue;}
 const before=exactBaseline(name,current.document);assert.deepEqual(current.document,before,`${name} default document drift`);
 let versions=readCli(['iam','list-policy-versions','--policy-arn',current.arn]).Versions;assert(versions.length>=1&&versions.length<=5);let deletedVersionId:string|undefined;
 if(existsSync(deleteIntent)&&!existsSync(deleteAck)){const intent=JSON.parse(readFileSync(deleteIntent,'utf8')),versionId=String(intent.versionId);assert(!versions.some((x:any)=>x.VersionId===versionId),`${name} pending deletion remains applied-unknown`);deletedVersionId=versionId;writes++;assert(writes<=8);save(`${name}.delete.ack.json`,{operation:'DeletePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,versionId,exactReadback:true,reconciledWithoutRetry:true,awsWrites:writes,at:new Date().toISOString()});}
 if(versions.length===5){const old=versions.filter((x:any)=>!x.IsDefaultVersion).sort((a:any,b:any)=>Date.parse(a.CreateDate)-Date.parse(b.CreateDate))[0];assert(old);deletedVersionId=String(old.VersionId);
  const intent=save(`${name}.delete.intent.json`,{operation:'DeletePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,versionId:deletedVersionId,at:new Date().toISOString()});cli(['iam','delete-policy-version','--policy-arn',current.arn,'--version-id',deletedVersionId]);writes++;assert(writes<=8);assert(!readCli(['iam','list-policy-versions','--policy-arn',current.arn]).Versions.some((x:any)=>x.VersionId===deletedVersionId));save(`${name}.delete.ack.json`,{intent,versionId:deletedVersionId,exactReadback:true,awsWrites:writes});}
 const afterSha256=sha(Buffer.from(JSON.stringify(after))),intent=save(`${name}.create.intent.json`,{operation:'CreatePolicyVersion',policyArn:`arn:aws:iam::<ACCOUNT_ID>:policy/${name}`,beforeDefaultVersionId:current.meta.DefaultVersionId,afterSha256,setAsDefault:true,at:new Date().toISOString()});
 const created=cli(['iam','create-policy-version','--policy-arn',current.arn,'--policy-document',JSON.stringify(after),'--set-as-default']).PolicyVersion;writes++;assert(writes<=8);const readback=live(name);assert.equal(readback.meta.DefaultVersionId,created.VersionId);assert.deepEqual(readback.document,after);save(`${name}.create.ack.json`,{intent,versionId:created.VersionId,deletedVersionId,afterSha256,exactReadback:true,awsWrites:writes});
}
const completionSha256=save('completion.json',{schemaVersion:'research-fast-path.qualified-managed-iam-completion.1',packetHash,campaignId:packet.context.campaignId,policies:definitions.map(x=>x[0]),awsWrites:writes,exactReadback:true,reconciledCalls:definitions.filter(([name])=>existsSync(join(out,`${name}.create.intent.json`))&&!existsSync(join(out,`${name}.delete.intent.json`))).map(([name])=>name),at:new Date().toISOString()});
console.log(JSON.stringify({status:'PASS_RECONCILED',campaignId:packet.context.campaignId,completionSha256,awsWrites:writes},null,2));
