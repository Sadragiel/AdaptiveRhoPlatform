/** Publish/verify the exact resolved pilot launch plan once. No deployment or invocation. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {contentHash} from '../lib/cloud-worker-contract.js';
const [mode,account,...rest]=process.argv.slice(2);assert.equal(rest.length,0);assert(['preflight','publish','verify'].includes(mode));assert.match(account??'',/^\d{12}$/);
const root=resolve(__dirname,'../..'),dir=join(root,'artifacts/pre-pilot/20260918-pilot-resolved-v2'),bytes=readFileSync(join(dir,'launch-plan.json'));
const plan=JSON.parse(bytes.toString()),sha=contentHash(bytes),key=`scientific-v2/launch-plans/${plan.campaignId}/${sha.slice(7)}.json`,bucket=`adaptive-rho-dev-artifacts-${account}-us-east-1`;
assert.equal(plan.account,account);assert.equal(sha,'sha256:b572cabd5964a213a8a83c5dfd2d15d3905ee5c5cb9875bc6810ca6d459575de');
const run=(args:string[])=>execFileSync('aws',[...args,'--profile','adaptive-rho-deploy','--region','us-east-1','--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,maxBuffer:8e6,env:{...process.env,AWS_MAX_ATTEMPTS:'1'}});
const json=(args:string[])=>JSON.parse(run(args));const save=(name:string,v:unknown)=>{const p=join(dir,name);if(!existsSync(p))writeFileSync(p,JSON.stringify(v,null,2),{flag:'wx'});};
const head=()=>{try{return json(['s3api','head-object','--bucket',bucket,'--key',key,'--expected-bucket-owner',account]);}
 catch(error:any){const detail=String(error?.stderr??error?.message??'');if(/\(404\)|Not Found|NoSuchKey/.test(detail))return null;throw error;}};
const identity=json(['sts','get-caller-identity']);assert.equal(identity.Account,account);assert.match(identity.Arn,/:assumed-role\/AdaptiveRhoPlatformDeploymentRole\//);
let observed=head();
if(mode==='preflight'){console.log(JSON.stringify({status:'PASS',bucket,key,sha256:sha,bytes:bytes.length,present:observed?1:0,writes:0}));process.exit(0);}
if(!observed){assert.equal(mode,'publish','plan absent');assert(!existsSync(join(dir,'launch-plan-publication-intent.json')),'uncertain prior write; verify only');
 save('launch-plan-publication-intent.json',{at:new Date().toISOString(),bucket,key,sha256:sha,bytes:bytes.length});
 const response=json(['s3api','put-object','--bucket',bucket,'--key',key,'--body',join(dir,'launch-plan.json'),'--content-type','application/json','--checksum-algorithm','SHA256','--if-none-match','*','--expected-bucket-owner',account]);
 assert(response.VersionId&&response.VersionId!=='null');save('launch-plan-publication-ack.json',{at:new Date().toISOString(),versionId:response.VersionId});
 observed=head();assert.equal(observed?.VersionId,response.VersionId);
}
assert(observed?.VersionId&&observed.VersionId!=='null');assert.equal(observed.ContentLength,bytes.length);const version=observed.VersionId,tmp=join(dir,'launch-plan.readback.tmp');
try{json(['s3api','get-object','--bucket',bucket,'--key',key,'--version-id',version,'--expected-bucket-owner',account,tmp]);const got=readFileSync(tmp);assert.equal(contentHash(got),sha);assert.deepEqual(got,bytes);}finally{try{require('node:fs').unlinkSync(tmp);}catch{}}
const receipt={at:new Date().toISOString(),bucket,key,version_id:version,sha256:sha,bytes:bytes.length,verifiedByExactVersionRead:true,funded:false,launched:false};save('launch-plan-publication-verified.json',receipt);console.log(JSON.stringify(receipt));
