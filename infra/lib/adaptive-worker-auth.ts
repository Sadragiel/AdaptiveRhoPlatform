import {validateAdaptiveRuntime,type AdaptiveTaskRuntime} from './adaptive-task-lifecycle.js';

export interface AdaptiveGatewayIdentity {
  runtime:AdaptiveTaskRuntime;roleId:string;functionAliasArn:string;functionVersion:string;urlDomain:string;
}
export interface AdaptiveGatewayContext {invokedFunctionArn:string;functionVersion:string}
/** Call only at the AWS_IAM Function URL boundary, with platform event/context.
 * This validates the already-authenticated identity, NOT a raw HTTP signature.
 * Deployment MUST prohibit untrusted direct Lambda InvokeFunction (ADR0126). */
export function authenticateAdaptiveWorker(event:any,context:AdaptiveGatewayContext,config:AdaptiveGatewayIdentity,nowMilliseconds:number) {
  const runtime=validateAdaptiveRuntime(config.runtime),account=runtime.cluster.split(':')[4];
  if(typeof config.roleId!=='string'||!/^AROA[A-Z0-9]{17}$/.test(config.roleId)||config.roleId.length!==21||
    typeof config.urlDomain!=='string'||!/^[a-z0-9]{1,64}\.lambda-url\.us-east-1\.on\.aws$/.test(config.urlDomain)||/[\r\n]/.test(config.urlDomain)||
    config.functionAliasArn!==`arn:aws:lambda:us-east-1:${account}:function:adaptive-rho-dev-adaptive-gateway:worker-ingress`||
    typeof config.functionVersion!=='string'||!/^[1-9][0-9]*$/.test(config.functionVersion)||/[\r\n]/.test(config.functionVersion)||
    context.invokedFunctionArn!==config.functionAliasArn||context.functionVersion!==config.functionVersion)throw Error('unreviewed adaptive gateway binding');
  const rc=event?.requestContext,iam=rc?.authorizer?.iam;
  if(event?.version!=='2.0'||event.routeKey!=='$default'||event.rawPath!=='/'||event.rawQueryString!==''||
    event.isBase64Encoded!==false||rc?.domainName!==config.urlDomain||rc?.accountId!==account||rc?.http?.method!=='POST'||
    rc?.http?.path!=='/'||iam?.accountId!==account||typeof iam?.userArn!=='string'||typeof iam?.userId!=='string'||
    !Number.isSafeInteger(nowMilliseconds)||!Number.isSafeInteger(rc?.timeEpoch)||
    rc.timeEpoch>nowMilliseconds+2000||nowMilliseconds-rc.timeEpoch>30000)throw Error('adaptive IAM task authentication absent/stale');
  const roleName=runtime.taskRole.split('/').at(-1)!;
  const prefix=`arn:aws:sts::${account}:assumed-role/${roleName}/`,session=iam.userArn.slice(prefix.length);
  if(!iam.userArn.startsWith(prefix)||!/^[a-f0-9]{32}$/.test(session)||session.length!==32||
    iam.userId!==`${config.roleId}:${session}`)throw Error('adaptive caller is not the pinned task-role session');
  if(typeof event.body!=='string'||Buffer.byteLength(event.body)>12288)throw Error('adaptive request body too large');
  const body=JSON.parse(event.body);
  if(JSON.stringify(body)!==event.body||!body||typeof body!=='object'||Array.isArray(body)||
    typeof body.campaign!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.campaign)||/[\r\n]/.test(body.campaign)||
    typeof body.token!=='string'||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(body.token)||body.token.length!==36||
    typeof body.dispatchHash!=='string'||body.dispatchHash.length!==71||!/^sha256:[a-f0-9]{64}$/.test(body.dispatchHash)||
    body.schemaVersion!==(body.operation==='ready'?'14B.adaptive-readiness-request.1':'14B.adaptive-gateway-request.1')||!['ready','bootstrap','guard','progress'].includes(body.operation))throw Error('invalid adaptive gateway request');
  const fields=['schemaVersion','campaign','token','dispatchHash','operation',...(body.operation==='progress'?['canonical',...(Object.hasOwn(body,'result')?['result']:[])]:[])];
  if(Object.keys(body).sort().join('|')!==fields.sort().join('|')||
    (body.operation==='progress'&&(typeof body.canonical!=='string'||Buffer.byteLength(body.canonical)>8192)))throw Error('unexpected adaptive gateway fields');
  return {taskId:runtime.cluster.replace(':cluster/',':task/')+'/'+session,
    request:body as {schemaVersion:'14B.adaptive-gateway-request.1'|'14B.adaptive-readiness-request.1';campaign:string;token:string;dispatchHash:string;operation:'ready'|'bootstrap'|'guard'|'progress';canonical?:string;result?:unknown}};
}
