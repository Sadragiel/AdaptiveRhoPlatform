import {fixture,hash} from './adaptive-result.js';
export async function authFixture(){
 const f=await fixture(),account='0'.repeat(12),taskId=f.expectation.taskId.split('/').at(-1)!;
 const config={runtime:f.d.runtime,roleId:'AROA'+'A'.repeat(17),functionAliasArn:`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`,functionVersion:'1',urlDomain:'fixture.lambda-url.us-east-1.on.aws'};
 const context={invokedFunctionArn:config.functionAliasArn,functionVersion:'1'};
 const event:any={version:'2.0',routeKey:'$default',rawPath:'/',rawQueryString:'',isBase64Encoded:false,
  requestContext:{accountId:account,domainName:config.urlDomain,timeEpoch:1000000,http:{method:'POST',path:'/'},authorizer:{iam:{accountId:account,
    userArn:`arn:aws:sts::${account}:assumed-role/adaptive-rho-dev-adaptive-worker/${taskId}`,userId:config.roleId+':'+taskId}}},
  body:JSON.stringify({schemaVersion:'14B.adaptive-gateway-request.1',campaign:f.d.campaign,token:f.d.token,dispatchHash:hash(f.d),operation:'bootstrap'})};
 return {f,config,context,event};
}
