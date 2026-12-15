"""Preflight, materialize and deploy only the qualified S8 execution-plane artifacts."""
import argparse
import base64
from copy import deepcopy
from datetime import datetime, timezone
from decimal import Decimal
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote

from archive_ch4_broker_qualification import HERE
from make_template import ACCOUNT, ASSETS, CFN, CLUSTER, CONTROL, REGION, TABLE
from run_study import aws_environment, study_environment


STACK = "AdaptiveRhoPlatform-dev-ExecutionPlane"
RELEASE = HERE.parents[1]/"tmp/chapter4-local-work/ch4-main-s8-candidate/release"
JOURNAL = RELEASE/"journal"
MUTATION = "step14b-chapter4-s8-runtime-20261208"
WATCH_VERSION = "AdaptiveWatchdogCampaignVersion3d01f59560d842e2"
WATCH_ALARM = "adaptive-rho-dev-execution-watchdog-errors"
DIRECT = {"WorkerTask","AdaptiveWatchdogFunction",WATCH_VERSION,"CoordinatorAD296816","Reconciler066B3B2B"}
RECONCILER_PERMISSION = "ReconcilerScheduleAllowEventRuleAdaptiveRhoPlatformdevExecutionPlaneReconcilerFBF2BABA75D9B7FC"
WATCHDOG_PERMISSION = "WatchdogScheduleAllowEventRuleAdaptiveRhoPlatformdevExecutionPlaneWatchdog2B8119C6B8288EF1"
DEPENDENT = {"LauncherDC0405AA","LauncherRoleDefaultPolicy40161F14",
   "AdaptiveWatchdogAsyncInvokeConfig","AdaptiveWatchdogSchedulePermission","CoordinatorRoleDefaultPolicyA39071B0",
   "ReconcilerRoleDefaultPolicyEA0E983A","WatchdogScheduleC50FCB48","ReconcilerSchedule5412E8F4",
   RECONCILER_PERMISSION,WATCHDOG_PERMISSION}
PASSIVE = {"AdaptiveControllerRole":"Policies","AdaptiveControllerWorkflow":"Definition",
           "ScientificV2FinalizerCompanion":"Definition","ScientificV2LaunchWorkflow":"Definition"}
PROPERTY_NAMES = {
    "WorkerTask":{"ContainerDefinitions"},"AdaptiveWatchdogFunction":{"Code"},WATCH_VERSION:{"Description"},
    "CoordinatorAD296816":{"Code","Environment"},"Reconciler066B3B2B":{"Code","Environment"},
    "LauncherDC0405AA":{"Environment"},"LauncherRoleDefaultPolicy40161F14":{"PolicyDocument"},
    "CoordinatorRoleDefaultPolicyA39071B0":{"PolicyDocument"},"ReconcilerRoleDefaultPolicyEA0E983A":{"PolicyDocument"},
    "AdaptiveWatchdogAsyncInvokeConfig":{"Qualifier"},"AdaptiveWatchdogSchedulePermission":{"FunctionName"},
    "WatchdogScheduleC50FCB48":{"Targets"},"ReconcilerSchedule5412E8F4":{"Targets"},
    WATCHDOG_PERMISSION:{"SourceArn"},RECONCILER_PERMISSION:{"FunctionName","SourceArn"},
}
DIRECT_PATHS = {
    "WorkerTask":{"/Properties/ContainerDefinitions/0/Image","/Properties/ContainerDefinitions/0/DockerLabels"},
    "AdaptiveWatchdogFunction":{"/Properties/Code/ImageUri"},WATCH_VERSION:{"/Properties/Description"},
    "CoordinatorAD296816":{"/Properties/Code/S3ObjectVersion","/Properties/Code/S3Key",
                           "/Properties/Environment/Variables/WORKER_TASK_DEFINITION_ARN"},
    "Reconciler066B3B2B":{"/Properties/Code/S3ObjectVersion","/Properties/Code/S3Key",
                          "/Properties/Environment/Variables/WORKER_TASK_DEFINITION_ARN"},
}
RETAINED_REPLACEMENTS = {"WorkerTask",WATCH_VERSION}
BOUND_REPLACEMENTS = {"AdaptiveWatchdogAsyncInvokeConfig","AdaptiveWatchdogSchedulePermission"}


def require(condition,message):
    if not condition:
        raise RuntimeError(message)


def aws(*args,env=None,absent=None):
    r=subprocess.run(["aws",*args,"--region",REGION,"--output","json","--no-cli-pager"],
       env=env or aws_environment(),capture_output=True,text=True)
    if r.returncode:
        if absent and re.search(absent,r.stderr):
            return None
        raise RuntimeError(r.stderr.split(" Go to https:")[0].strip())
    return json.loads(r.stdout) if r.stdout.strip() else {}


def assume(role):
    arn=f"arn:aws:iam::{ACCOUNT}:role/cdk-hnb659fds-{role}-{ACCOUNT}-{REGION}"
    data=aws("sts","assume-role","--role-arn",arn,"--role-session-name","chapter4-s8-release","--duration-seconds","900")["Credentials"]
    env={k:v for k,v in aws_environment().items() if k not in ("AWS_PROFILE","AWS_DEFAULT_PROFILE")}
    return env|{"AWS_ACCESS_KEY_ID":data["AccessKeyId"],"AWS_SECRET_ACCESS_KEY":data["SecretAccessKey"],
                "AWS_SESSION_TOKEN":data["SessionToken"]}


def encode(value):
    return (json.dumps(value,sort_keys=True,separators=(",",":"))+"\n").encode()


def save(path, value):
    if not isinstance(value,bytes):
        value=encode(value)
    if path.exists():
        require(path.read_bytes()==value,f"Immutable record differs: {path.name}")
        return
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open("xb") as file:
        file.write(value)
        file.flush()
        os.fsync(file.fileno())


def receipt(name, data):
    save(JOURNAL/(name+".json"),{"at":datetime.now(timezone.utc).isoformat(),"data":data})


def intent(name, data):
    require(not (JOURNAL/(name+"-intent.json")).exists(),f"Prior {name} intent requires read-only reconciliation")
    receipt(name+"-intent",data)


def item(pk,sk,env):
    return aws("dynamodb","get-item","--table-name",TABLE.rsplit("/",1)[1],"--consistent-read","--key",
       json.dumps({"pk":{"S":pk},"sk":{"S":sk}}),env=env).get("Item",{})


def template(env, changeset=None):
    args=("cloudformation","get-template","--stack-name",STACK,"--template-stage","Original")
    if changeset:
        args+=("--change-set-name",changeset)
    raw=aws(*args,env=env)["TemplateBody"]
    return json.loads(raw) if isinstance(raw,str) else raw


def stack(env):
    return aws("cloudformation","describe-stacks","--stack-name",STACK,env=env)["Stacks"][0]


def project(baseline,artifacts,versions):
    result=deepcopy(baseline)
    resources=result["Resources"]
    require(len(resources)==500,"Live resource quota baseline differs")
    require(all(resources[r]["UpdateReplacePolicy"]=="Retain" for r in RETAINED_REPLACEMENTS),"Retain fence is missing")
    worker=resources["WorkerTask"]["Properties"]["ContainerDefinitions"][0]
    current=worker["Image"]["Fn::Join"][1]
    require(current[2]==artifacts["worker"]["base"] and worker["StopTimeout"]==20,"Worker image or stop grace differs")
    current[2]=artifacts["worker"]["digest"]
    worker.setdefault("DockerLabels",{})["adaptive.rho.research.profile"]="chapter4-approved-research-v1"
    q=resources["AdaptiveWatchdogFunction"]["Properties"]["Code"]
    require(q["ImageUri"].endswith("@"+artifacts["watchdog"]["base"]),"Watchdog image baseline differs")
    q["ImageUri"]=q["ImageUri"].rsplit("@",1)[0]+"@"+artifacts["watchdog"]["digest"]
    resources[WATCH_VERSION]["Properties"]["Description"]="Chapter 4 S8 watchdog "+artifacts["watchdog"]["digest"][7:19]
    for name in ("coordinator","reconciler"):
        package=artifacts[name]
        function=resources[package["logical_id"]]["Properties"]
        require(function["Handler"]=="index.handler","ZIP Lambda handler differs")
        function["Code"].update({"S3Key":zip_key(package),"S3ObjectVersion":versions[name]})
    require({r for r in resources if resources[r]!=baseline["Resources"][r]}==DIRECT,"Unexpected direct resource changes")
    return result


def zip_key(doc):
    return f"adaptive-release/ch4-20261208/runtime/{doc['sha256'][7:]}.zip"


def local_gate(artifacts):
    outcome=json.loads((HERE/"technical/ch4-s7-v3-independent-verification.json").read_bytes())
    replay=json.loads((HERE/"technical/ch4-s8-exact-candidate-lifecycle-replay.json").read_bytes())
    require(len(outcome["runs"])==3 and all(row["status"]=="PASS" for row in outcome["runs"]),"S7 verification incomplete")
    require(replay["status"]=="PASS" and replay["worker"]==artifacts["worker"]["digest"]
            and replay["watchdog"]==artifacts["watchdog"]["digest"],"Exact-image qualification differs")
    log=(HERE/"technical/ch4-s8-infra-qualified-tests.log").read_text(encoding="utf-8")
    require(re.search(r"^ℹ fail 0\s*$",log,re.M) and re.search(r"^ℹ pass 25[0-9]{2}\s*$",log,re.M),
            "Full infrastructure suite has not passed")
    require(any((RELEASE/"cdk.qualified.out").glob("*.template.json")),"CDK synth outputs absent")
    for name in ("coordinator","reconciler"):
        row=artifacts[name]
        require(sha256((RELEASE/row["file"]).read_bytes()).hexdigest()==row["sha256"][7:],"ZIP hash differs")


def preflight(artifacts,env):
    local_gate(artifacts)
    actor=aws("sts","get-caller-identity")
    require(actor["Account"]==ACCOUNT and "assumed-role/AdaptiveRhoPlatformDeploymentRole/" in actor["Arn"],"Unexpected AWS actor")
    state=stack(env)
    require(state["StackStatus"]=="UPDATE_COMPLETE"
            and state["RoleARN"]==f"arn:aws:iam::{ACCOUNT}:role/{CFN}","ExecutionPlane service role or state differs")
    baseline=template(env)
    prior=HERE.parents[1]/"tmp/chapter4-local-work/ecs-phased-runtime-qualification/live/deployed-retry-template.json"
    require(baseline==json.loads(prior.read_bytes()),"ExecutionPlane differs from the exact S7 baseline")
    project(baseline,artifacts,{"coordinator":"PENDING-VERSION","reconciler":"PENDING-VERSION"})
    role=aws("iam","get-role-policy","--role-name",CFN,"--policy-name","AdaptiveRhoChapter4RuntimeCodeVersions")["PolicyDocument"]
    from zipfile import ZipFile
    with ZipFile(HERE/"technical/ch4-research-one-time-admin-v2.zip") as packet:
        expected=json.loads(packet.read("ch4-research-one-time-admin-v2/admission-template.json"))["Resources"]["RuntimeCodeScope"]["Properties"]["PolicyDocument"]
    require(role==expected,"Pinned ZIP access on the CloudFormation role differs")
    study=study_environment()
    control=item(CONTROL,"STATE",study)
    require(control.get("active")=={"S":"none"} and control.get("qualification_held")=={"N":"968840"},"Research lock or qualification balance differs")
    reserved=item("MONTH#2026-12","EXECUTION_RESERVATIONS",study)
    require(reserved["reserved_micro_usd"]=={"N":"13312952"} and reserved["cap_micro_usd"]=={"N":"13312952"},
            "December ledger differs")
    cap=item("EXECUTION_GLOBAL","CAPACITY",study)
    cluster=aws("ecs","describe-clusters","--clusters",CLUSTER)["clusters"][0]
    require(cluster["runningTasksCount"]==cluster["pendingTasksCount"]==0 and cap["active"]=={"N":"0"},"Workload is not idle")
    alarms=aws("cloudwatch","describe-alarms","--alarm-names",WATCH_ALARM)["MetricAlarms"]
    require(len(alarms)==1 and alarms[0]["StateValue"]=="OK","Watchdog is not healthy")
    budgets=[]
    projected=Decimal("0.83")+Decimal("0.05")
    require(Decimal(control["qualification_held"]["N"])/1_000_000+projected < 2,"Workspace qualification budget exhausted")
    for name,expected in (("My Budget",15),("adaptive-rho-dev-monthly-5usd",150),("AdaptiveRhoPlatform-Monthly-20USD",150)):
        row=aws("budgets","describe-budget","--account-id",ACCOUNT,"--budget-name",name)["Budget"]
        limit=Decimal(row["BudgetLimit"]["Amount"])
        observed=Decimal(row["CalculatedSpend"]["ActualSpend"]["Amount"])
        forecast=Decimal(row["CalculatedSpend"].get("ForecastedSpend",{}).get("Amount","0"))
        require(limit==expected and max(observed,forecast)+projected<limit,"Qualification lacks AWS Budget headroom")
        budgets.append({"name":name,"reported_actual":str(observed),"limit":str(limit)})
    return baseline,state,{"qualification_micro_usd":int(control["qualification_held"]["N"]),
                           "ledger_micro_usd":int(reserved["reserved_micro_usd"]["N"]),
                           "capacity":0,"budgets":budgets,"templates":500,"source":"S7 retained exact baseline"}


def publish_zip(name,path,key,signed,content_type):
    digest=sha256(path.read_bytes()).hexdigest()
    checksum=base64.b64encode(bytes.fromhex(digest)).decode()
    target=("--bucket",ASSETS,"--key",key,"--expected-bucket-owner",ACCOUNT)
    ack=JOURNAL/(name+"-ack.json")
    if ack.exists():
        version=json.loads(ack.read_bytes())["data"]["version"]
    else:
        prior=aws("s3api","head-object",*target,env=signed,absent=r"\(404\)|\(NotFound\)")
        require(prior is None,f"Object already exists: {key}")
        intent(name,{"key":key,"sha256":digest})
        version=aws("s3api","put-object",*target,"--if-none-match","*","--checksum-sha256",checksum,
                    "--server-side-encryption","AES256","--content-type",content_type,"--body",str(path),env=signed)["VersionId"]
    head=aws("s3api","head-object",*target,"--version-id",version,"--checksum-mode","ENABLED",env=signed)
    require(version not in ("","null") and head["VersionId"]==version and head["ChecksumSHA256"]==checksum
            and head["ContentLength"]==path.stat().st_size,"Exact versioned S3 artifact is not confirmed")
    if not ack.exists():
        receipt(name+"-ack",{"version":version,"key":key,"sha256":digest})
    return version


def push(name,image,tag_override=None):
    repo="adaptive-rho-dev-workers"
    registry=f"{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com"
    tag=tag_override or f"step14b-chapter4-s8-{name}-20261208"
    remote=f"{registry}/{repo}:{tag}"
    meta=aws("ecr","describe-repositories","--repository-names",repo)["repositories"][0]
    require(meta["imageTagMutability"]=="IMMUTABLE","ECR tags must be immutable")
    def remote_state():
        return aws("ecr","describe-images","--repository-name",repo,"--image-ids","imageTag="+tag,absent="ImageNotFoundException")
    existing=remote_state()
    ack=JOURNAL/(name+"-image-ack.json")
    if ack.exists():
        require(existing and existing["imageDetails"][0]["imageDigest"]==image["digest"],"Published image differs")
        return
    require(existing is None,"Destination image tag already exists")
    local=subprocess.check_output(["docker","--host","npipe:////./pipe/dockerDesktopLinuxEngine","image","inspect",image["digest"]])
    require(json.loads(local)[0]["Id"]==image["digest"],"Local qualified image differs")
    with tempfile.TemporaryDirectory() as temp:
        docker=["docker","--config",temp,"--host","npipe:////./pipe/dockerDesktopLinuxEngine"]
        password=subprocess.run(["aws","ecr","get-login-password","--region",REGION],env=aws_environment(),capture_output=True,check=True).stdout
        subprocess.run([*docker,"login","--username","AWS","--password-stdin",registry],input=password,capture_output=True,check=True)
        subprocess.run([*docker,"tag",image["digest"],remote],capture_output=True,check=True)
        intent(name+"-image",{"tag":remote,"digest":image["digest"]})
        subprocess.run([*docker,"push",remote],capture_output=True,check=True)
    seen=remote_state()
    require(seen and seen["imageDetails"][0]["imageDigest"]==image["digest"],"Exact ECR publication readback differs")
    receipt(name+"-image-ack",{"tag":remote,"digest":image["digest"]})


def stage(artifacts,baseline,state,deploy):
    for name in ("worker","watchdog"):
        push(name,artifacts[name])
    publisher=assume("file-publishing-role")
    versions={name:publish_zip(name+"-zip",RELEASE/artifacts[name]["file"],zip_key(artifacts[name]),publisher,"application/zip")
              for name in ("coordinator","reconciler")}
    final=project(baseline,artifacts,versions)
    path=RELEASE/"exact-s8-template.json"
    save(path,final)
    template_key=f"adaptive-release/medium-calibration/{sha256(path.read_bytes()).hexdigest()}.json"
    version=publish_zip("execution-template",path,template_key,publisher,"application/json")
    request={"StackName":state["StackId"],"ChangeSetName":MUTATION,"ChangeSetType":"UPDATE","ClientToken":MUTATION,
       "RoleARN":state["RoleARN"],"Capabilities":["CAPABILITY_NAMED_IAM"],
       "TemplateURL":f"https://{ASSETS}.s3.{REGION}.amazonaws.com/{template_key}?versionId={quote(version,safe='')}",
       "Parameters":[{"ParameterKey":row["ParameterKey"],"UsePreviousValue":True} for row in state["Parameters"]]}
    params=RELEASE/"change-set-request.json"
    save(params,request)
    intent("change-set",{"stack":state["StackId"],"change_set":MUTATION,"template_key":template_key,"template_version":version})
    result=aws("cloudformation","create-change-set","--cli-input-json","file://"+str(params),env=deploy)
    require(result["StackId"]==state["StackId"],"Unexpected change set stack")
    receipt("change-set-ack",{"id":result["Id"],"stack":result["StackId"]})
    print(json.dumps({"change_set":result["Id"],"template_version":version,"resources":500}))


def review_passive(logical,change,baseline):
    field=PASSIVE[logical]
    properties=baseline["Resources"][logical]["Properties"]
    require(len(change["Details"])==1 and change["Replacement"]=="False" and not change.get("PolicyAction"),
            f"Truncated passive property effect differs: {logical}")
    entry=change["Details"][0]
    target=entry["Target"]
    require(entry["ChangeSource"]=="DirectModification" and entry["Evaluation"]=="Static"
            and target["Path"]=="/Properties/"+field and target["RequiresRecreation"]=="Never"
            and all(re.fullmatch(r"\(Truncated-Signature\):[0-9a-f]{64}",target[k]) for k in ("BeforeValue","AfterValue")),
            f"Passive property is not AWS's truncated comparison: {logical}")
    before,after=(json.loads(change[name]) for name in ("BeforeContext","AfterContext"))
    before["Properties"].pop(field)
    after["Properties"].pop(field)
    require(before==after,f"Passive surrounding properties differ: {logical}")
    if field=="Policies":
        role=properties["RoleName"]
        names=aws("iam","list-role-policies","--role-name",role)["PolicyNames"]
        require(sorted(names)==sorted(p["PolicyName"] for p in properties[field]),"Passive policy inventory differs")
        current=[{"PolicyName":p["PolicyName"],"PolicyDocument":aws(
            "iam","get-role-policy","--role-name",role,"--policy-name",p["PolicyName"])["PolicyDocument"]} for p in properties[field]]
    else:
        arn=f"arn:aws:states:{REGION}:{ACCOUNT}:stateMachine:{properties['StateMachineName']}"
        current=json.loads(aws("stepfunctions","describe-state-machine","--state-machine-arn",arn)["definition"])
    require(current==properties[field],f"Passive live property differs: {logical}")


def review_and_execute(deploy,baseline):
    issued=json.loads((JOURNAL/"change-set-ack.json").read_bytes())["data"]
    id=issued["id"]
    args=("cloudformation","describe-change-set","--change-set-name",id,"--stack-name",issued["stack"])
    for _ in range(35):
        standard=aws(*args,env=deploy)
        if standard["Status"] not in ("CREATE_PENDING","CREATE_IN_PROGRESS"):
            break
        time.sleep(2)
    detailed=aws(*args,"--include-property-values",env=deploy)
    expected=json.loads((RELEASE/"exact-s8-template.json").read_bytes())
    require(template(deploy,id)==expected,"Change-set template differs")
    for name,data in (("standard",standard),("detailed",detailed)):
        require(data["Status"]=="CREATE_COMPLETE" and data["ExecutionStatus"]=="AVAILABLE"
                and data["StackId"]==issued["stack"] and not data.get("NextToken"),f"Change set {name} unavailable")
        observed={}
        for entry in data["Changes"]:
            change=entry["ResourceChange"]
            logical=change["LogicalResourceId"]
            require(logical not in observed and change["Action"]=="Modify"
                    and baseline["Resources"].get(logical,{}).get("Type")==change["ResourceType"],
                    f"Unexpected action or resource type: {logical}")
            if logical in PASSIVE:
                require(name=="detailed" and baseline["Resources"][logical]==expected["Resources"][logical],
                        f"Passive property unexpectedly modified in the submitted template: {logical}")
                review_passive(logical,change,baseline)
                observed[logical]=change
                continue
            expected_policy="ReplaceAndRetain" if logical in RETAINED_REPLACEMENTS else (
                "ReplaceAndDelete" if logical in BOUND_REPLACEMENTS else None)
            allowed_replacement={"False","Conditional"} if logical in {WATCHDOG_PERMISSION,RECONCILER_PERMISSION} else {"False"}
            require(logical in DIRECT|DEPENDENT and ((change.get("Replacement") in allowed_replacement
                        and expected_policy is None and not change.get("PolicyAction"))
                        or change.get("Replacement")=="True" and change.get("PolicyAction")==expected_policy and expected_policy is not None),
                   f"Unexpected change set mutation: {logical} {change.get('PolicyAction')}")
            for detail in change["Details"]:
                target=detail["Target"]
                require(target["Name"] in PROPERTY_NAMES[logical],f"Unexpected property: {logical} {target['Name']}")
                if name=="detailed" and logical in DIRECT_PATHS:
                    require(target["Path"] in DIRECT_PATHS[logical],f"Unexpected property path: {logical} {target['Path']}")
                cause=detail.get("CausingEntity")
                require(not cause or cause in {"WorkerTask","AdaptiveWatchdogFunction.Arn",WATCH_VERSION+".Version",
                    "WatchdogScheduleC50FCB48.Arn","Reconciler066B3B2B.Arn","ReconcilerSchedule5412E8F4.Arn"},
                    f"Unexpected dependency: {logical} {cause}")
            observed[logical]=change
        require(DIRECT <= observed.keys(),"One or more direct changes missing")
        save(RELEASE/(name+"-review.json"),data)
    intent("execute",{"id":id,"template_sha256":sha256((RELEASE/"exact-s8-template.json").read_bytes()).hexdigest()})
    aws("cloudformation","execute-change-set","--change-set-name",id,"--stack-name",issued["stack"],"--client-request-token",MUTATION,env=deploy)
    for _ in range(10):
        read=stack(deploy)
        effect=aws(*args,env=deploy)["ExecutionStatus"]
        if effect in ("EXECUTE_IN_PROGRESS","EXECUTE_COMPLETE"):
            break
        time.sleep(2)
    require(effect in ("EXECUTE_IN_PROGRESS","EXECUTE_COMPLETE"),"Change-set execute requires read-only reconciliation")
    receipt("execute-ack",{"stack":read["StackId"],"state":read["StackStatus"]})
    print(json.dumps({"stack":read["StackId"],"status":read["StackStatus"]}))


def verify(artifacts,deploy):
    expected=json.loads((RELEASE/"exact-s8-template.json").read_bytes())
    stage=json.loads((JOURNAL/"execute-ack.json").read_bytes())
    for _ in range(90):
        final=stack(deploy)
        require(final["StackId"]==stage["data"]["stack"]
                and final["StackStatus"] in ("UPDATE_COMPLETE","UPDATE_IN_PROGRESS","UPDATE_COMPLETE_CLEANUP_IN_PROGRESS"),
                f"ExecutionPlane did not update safely: {final['StackStatus']}")
        if final["StackStatus"]=="UPDATE_COMPLETE" and template(deploy)==expected:
            break
        time.sleep(5)
    else:
        raise RuntimeError("ExecutionPlane terminal template readback remains unconfirmed")
    def physical(logical):
        return aws("cloudformation","describe-stack-resource","--stack-name",STACK,"--logical-resource-id",logical,
                   env=deploy)["StackResourceDetail"]["PhysicalResourceId"]
    worker,watchdog=physical("WorkerTask"),physical(WATCH_VERSION)
    require(worker != f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/adaptive-rho-dev-worker:12"
            and re.fullmatch(rf"arn:aws:lambda:{REGION}:{ACCOUNT}:function:adaptive-rho-dev-adaptive-watchdog:[1-9][0-9]*",watchdog)
            and not watchdog.endswith(":53"),"New qualified worker or watchdog version missing")
    configuration=aws("ecs","describe-task-definition","--task-definition",worker)["taskDefinition"]
    container=configuration["containerDefinitions"][0]
    require(configuration["taskDefinitionArn"]==worker and container["image"].endswith("@"+artifacts["worker"]["digest"])
            and container["dockerLabels"]["adaptive.rho.research.profile"]=="chapter4-approved-research-v1"
            and container["stopTimeout"]==20,"Deployed worker scope differs")
    previous=aws("ecs","describe-task-definition","--task-definition","adaptive-rho-dev-worker:12")["taskDefinition"]
    require(previous["containerDefinitions"][0]["image"].endswith("@"+artifacts["worker"]["base"]),"Previous ECS revision not retained")
    for name in ("coordinator","reconciler"):
        code=base64.b64encode(bytes.fromhex(artifacts[name]["sha256"][7:])).decode()
        update=aws("lambda","get-function-configuration","--function-name",f"adaptive-rho-dev-execution-{name}")
        require(update["CodeSha256"]==code and update["LastUpdateStatus"]=="Successful"
                and update["Environment"]["Variables"]["WORKER_TASK_DEFINITION_ARN"]==worker,"Deployed Lambda ZIP or task binding differs")
    for arn,expected_digest in ((watchdog,artifacts["watchdog"]["digest"]),
                                (watchdog.rsplit(":",1)[0]+":53",artifacts["watchdog"]["base"])):
        function=aws("lambda","get-function","--function-name",arn)
        require(function["Configuration"]["FunctionArn"]==arn
                and function["Code"]["ResolvedImageUri"].endswith("@"+expected_digest),"Expected watchdog image readback differs")
    targets=aws("events","list-targets-by-rule","--rule","adaptive-rho-dev-execution-watchdog-tick")["Targets"]
    require(len(targets)==1 and targets[0]["Arn"]==watchdog,"Scheduled watchdog is bound to a foreign version")
    deployed=int(datetime.now(timezone.utc).timestamp())
    scope=study_environment()
    for _ in range(36):
        alarm=aws("cloudwatch","describe-alarms","--alarm-names",WATCH_ALARM)["MetricAlarms"][0]
        wait_time=int(alarm.get("Period",60))*int(alarm["EvaluationPeriods"])
        heartbeat=int(item("WATCHDOG","HEALTH",scope)["last_success"]["N"])
        now=int(datetime.now(timezone.utc).timestamp())
        if now-deployed>=wait_time and heartbeat>=deployed and 0<=now-heartbeat<=90 and alarm["StateValue"]=="OK":
            break
        time.sleep(5)
    else:
        raise RuntimeError("Scheduled watchdog health after cutoff has not been confirmed")
    require(item("EXECUTION_GLOBAL","CAPACITY",scope)["active"]=={"N":"0"},"Unexpected capacity after deployment")
    entry={"at":datetime.now(timezone.utc).isoformat(),"worker":worker,"watchdog":watchdog,"heartbeat":heartbeat,
           "alarm":alarm["StateValue"],"template_sha256":sha256((RELEASE/"exact-s8-template.json").read_bytes()).hexdigest()}
    save(HERE/"technical/ch4-s8-deployment-readback.json",entry)
    print(json.dumps(entry))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("operation",choices=("preflight","stage","execute","verify"))
    args=parser.parse_args()
    artifacts=json.loads((RELEASE/"artifacts.json").read_bytes())
    deploy=assume("deploy-role")
    if args.operation=="verify":
        verify(artifacts,deploy)
        return
    baseline,live,observed=preflight(artifacts,deploy)
    if args.operation=="preflight":
        print(json.dumps(observed))
    elif args.operation=="stage":
        stage(artifacts,baseline,live,deploy)
    else:
        review_and_execute(deploy,baseline)


if __name__=="__main__":
    main()
