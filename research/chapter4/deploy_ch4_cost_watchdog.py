"""Release the exact-admission watchdog without changing the qualified worker."""
from argparse import ArgumentParser
from copy import deepcopy
from datetime import datetime, timezone
from decimal import Decimal
from hashlib import sha256
import json
import time
from urllib.parse import quote

import deploy_s8_candidate as core
from archive_ch4_broker_qualification import HERE, PACKAGE
from export_ch4_aws_results import pinned
from run_s8_qualification import verify_packet_roster
from run_study import study_environment


RELEASE=HERE.parents[1]/"tmp/chapter4-local-work/ch4-watchdog-cost/release"
BASE=core.RELEASE/"exact-s8-template.json"
BASE_PROOF=HERE/"technical/ch4-s8-deployment-readback.json"
PROOF=HERE/"technical/ch4-cost-watchdog-readback.json"
COST=HERE/"protocol/ch4-main-release-cost-scenarios.json"
WATCHDOG="AdaptiveWatchdogFunction"
OLD_IMAGE="sha256:cb40ed4fdec04a291b0d9f49610491209900488f065d70dd65625603b3536ecc"
IMAGE_TAG="adaptive-rho-ch4-watchdog:exact-admission-v2-20261208"
REMOTE_TAG="step14b-chapter4-watchdog-exact-admission-20261208"
MUTATION="step14b-ch4-watchdog-exact-admission-20261208"


def local_inputs():
    digest, arch, platform=(RELEASE/"image-identity-v2.txt").read_text(encoding="utf-8-sig").split()
    core.require(arch=="amd64" and platform=="linux" and digest.startswith("sha256:"),"Unexpected watchdog image")
    qualification=json.loads((HERE/"technical/ch4-cost-watchdog-local-qualification.json").read_bytes())
    core.require(qualification["status"]=="LOCAL_PASS" and qualification["image"]==digest and
                 qualification["infrastructure_passed"]==2531 and qualification["template_resources"]==500,
                 "Local release inventory differs")
    workspace=HERE.parents[1]
    for relative,value in qualification["inventory"].items():
        path=(workspace/relative).resolve()
        core.require(path.is_relative_to(workspace) and "sha256:"+sha256(path.read_bytes()).hexdigest()==value,
                     f"Local qualification evidence differs: {relative}")
    verdict=json.loads((RELEASE/"verify-runtime-v2.json").read_bytes())
    core.require(verdict["status"]=="PASS_INSTALLED_ADAPTIVE_HOST" and verdict["network"] is False,
                 "Hardened installed image verification missing")
    expected={"idle":{"registry":1,"admission":0,"slot":0,"scans":1,"heartbeat":1},
              "stopped":{"registry":1,"admission":1,"slot":2,"scans":1,"heartbeat":1},
              "denied":{"registry":1,"admission":1,"slot":0,"scans":0,"heartbeat":0},
              "corrupt":{"registry":1,"admission":2,"slot":0,"scans":0,"heartbeat":0}}
    for mode, trace in expected.items():
        log=(RELEASE/f"replay-v2-{mode}.log").read_text(encoding="utf-8-sig").splitlines()
        core.require({"mode":mode,"trace":trace} in [json.loads(line) for line in log if line.startswith('{"mode"')],
                     f"Network-disabled watchdog replay differs: {mode}")
    tests=(HERE/"technical/ch4-watchdog-exact-admission-v2-final.log").read_text(encoding="utf-8-sig")
    core.require("ℹ pass 2531" in tests and "ℹ fail 0" in tests,"Full infrastructure verification incomplete")
    core.require(any((RELEASE/"cdk-v2.out").glob("*.template.json")),"CDK synth outputs absent")
    return {"tag":IMAGE_TAG,"digest":digest,"base":OLD_IMAGE}


def project(baseline,image):
    result=deepcopy(baseline)
    resources=result["Resources"]
    core.require(len(resources)==500,"ExecutionPlane logical-resource count differs")
    code=resources[WATCHDOG]["Properties"]["Code"]
    core.require(code["ImageUri"].endswith("@"+OLD_IMAGE)
                 and resources[core.WATCH_VERSION]["UpdateReplacePolicy"]=="Retain","Watchdog replacement fence differs")
    code["ImageUri"]=code["ImageUri"].rsplit("@",1)[0]+"@"+image["digest"]
    resources[core.WATCH_VERSION]["Properties"]["Description"]="Chapter 4 exact admission watchdog "+image["digest"][7:19]
    core.require({key for key in resources if resources[key]!=baseline["Resources"][key]}==
                 {WATCHDOG,core.WATCH_VERSION},"Unexpected ExecutionPlane projection drift")
    return result


def preflight(deploy,baseline):
    stack=core.stack(deploy)
    core.require(stack["StackStatus"]=="UPDATE_COMPLETE" and
                 stack["RoleARN"]==f"arn:aws:iam::{core.ACCOUNT}:role/{core.CFN}","ExecutionPlane is not idle")
    core.require(core.template(deploy)==baseline,"Live ExecutionPlane differs from the qualified release")
    inherited=json.loads(BASE_PROOF.read_bytes())
    scope=json.loads((PACKAGE/"study-scope.json").read_bytes())
    for id in scope["package_qualification_ids"]:
        path=HERE/"technical/ch4-s8-aws-qualification"/id
        result=json.loads((path/"verified.json").read_bytes())
        core.require(result["status"]=="PASS" and result["worker"]==inherited["worker"]
                     and "infrastructure_failure" not in result["count"]
                     and json.loads((path/"close-ack.json").read_bytes())["active"]=="none",
                     "S8 qualification remains open")
        report=pinned(result["result"],path)
        actual=json.loads((path/"ecs-readback.json").read_bytes())["tasks"]
        verify_packet_roster(report,{task["taskArn"]:task for task in actual},tuple(result["lanes"]))
    env=study_environment()
    status=core.item(core.CONTROL,"STATE",env)
    core.require(status["active"]=={"S":"none"} and int(status["qualification_held"]["N"])<=2_000_000,
                 "Study qualification is active or outside its limit")
    cluster=core.aws("ecs","describe-clusters","--clusters",core.CLUSTER)["clusters"][0]
    core.require(cluster["runningTasksCount"]==cluster["pendingTasksCount"]==0 and
                 core.item("EXECUTION_GLOBAL","CAPACITY",env)["active"]=={"N":"0"},"ECS is not idle")
    core.require(core.aws("cloudwatch","describe-alarms","--alarm-names",core.WATCH_ALARM)["MetricAlarms"][0]["StateValue"]=="OK",
                 "The qualified scheduled watchdog is unhealthy")
    # The cost-only deployment is included in the main-study contingency.
    cost=json.loads(COST.read_bytes())
    core.require(Decimal(cost["broker_total_upper_planned_usd"])<300,"Study cost ceiling would be exceeded")
    budgets={}
    for name,limit in (("My Budget",15),("adaptive-rho-dev-monthly-5usd",150),("AdaptiveRhoPlatform-Monthly-20USD",150)):
        budget=core.aws("budgets","describe-budget","--account-id",core.ACCOUNT,"--budget-name",name)["Budget"]
        actual=Decimal(budget["CalculatedSpend"]["ActualSpend"]["Amount"])
        forecast=Decimal(budget["CalculatedSpend"].get("ForecastedSpend",{}).get("Amount","0"))
        core.require(Decimal(budget["BudgetLimit"]["Amount"])==limit and max(actual,forecast)+Decimal("0.05")<limit,
                     f"Insufficient budget headroom: {name}")
        budgets[name]={"actual":str(actual),"forecast":str(forecast),"limit":limit}
    core.require(not core.item(core.CONTROL,"RELEASE",env),"Main release is already armed")
    return stack, budgets


def stage(stack,baseline,image,budgets):
    expected=project(baseline,image)
    path=RELEASE/"exact-s8-template.json"
    core.save(path,expected)
    core.receipt("preflight",{"budgets":budgets,"template_sha256":sha256(path.read_bytes()).hexdigest(),"resources":500})
    core.push("watchdog",image,REMOTE_TAG)
    publisher=core.assume("file-publishing-role")
    key=f"adaptive-release/medium-calibration/{sha256(path.read_bytes()).hexdigest()}.json"
    version=core.publish_zip("execution-template",path,key,publisher,"application/json")
    request={"StackName":stack["StackId"],"ChangeSetName":MUTATION,"ChangeSetType":"UPDATE","ClientToken":MUTATION,
       "RoleARN":stack["RoleARN"],"Capabilities":["CAPABILITY_NAMED_IAM"],
       "TemplateURL":f"https://{core.ASSETS}.s3.{core.REGION}.amazonaws.com/{key}?versionId={quote(version,safe='')}",
       "Parameters":[{"ParameterKey":item["ParameterKey"],"UsePreviousValue":True} for item in stack["Parameters"]]}
    req=RELEASE/"change-set-request.json"
    core.save(req,request)
    core.intent("change-set",{"stack":stack["StackId"],"change_set":MUTATION,"template_key":key,"template_version":version})
    response=core.aws("cloudformation","create-change-set","--cli-input-json","file://"+str(req),env=core.assume("deploy-role"))
    core.require(response["StackId"]==stack["StackId"],"Unexpected change set stack")
    core.receipt("change-set-ack",{"id":response["Id"],"stack":response["StackId"]})
    print(json.dumps({"change_set":response["Id"],"resources":500,"template_version":version}))


def verify(image,deploy,baseline):
    inherited=json.loads(BASE_PROOF.read_bytes())
    expected=project(baseline,image)
    for _ in range(45):
        status=core.stack(deploy)["StackStatus"]
        core.require(status in ("UPDATE_COMPLETE","UPDATE_IN_PROGRESS","UPDATE_COMPLETE_CLEANUP_IN_PROGRESS"),
                     f"Watchdog replacement halted: {status}")
        if status=="UPDATE_COMPLETE" and core.template(deploy)==expected:
            break
        time.sleep(5)
    else:
        raise RuntimeError("Watchdog replacement needs read-only reconciliation")
    def physical(logical):
        return core.aws("cloudformation","describe-stack-resource","--stack-name",core.STACK,"--logical-resource-id",
                        logical,env=deploy)["StackResourceDetail"]["PhysicalResourceId"]
    arn,worker=physical(core.WATCH_VERSION),physical("WorkerTask")
    core.require(arn!=inherited["watchdog"] and worker==inherited["worker"],"Qualified version preservation differs")
    for name,digest in ((arn,image["digest"]),(inherited["watchdog"],OLD_IMAGE)):
        config=core.aws("lambda","get-function","--function-name",name)
        core.require(config["Configuration"]["FunctionArn"]==name and
                     config["Code"]["ResolvedImageUri"].endswith("@"+digest),"Version-pinned watchdog image readback differs")
    targets=core.aws("events","list-targets-by-rule","--rule","adaptive-rho-dev-execution-watchdog-tick")["Targets"]
    core.require(len(targets)==1 and targets[0]["Arn"]==arn,"Watchdog schedule does not target the repaired version")
    after=int(datetime.now(timezone.utc).timestamp())
    env=study_environment()
    for _ in range(50):
        alarm=core.aws("cloudwatch","describe-alarms","--alarm-names",core.WATCH_ALARM)["MetricAlarms"][0]
        beat=int(core.item("WATCHDOG","HEALTH",env)["last_success"]["N"])
        now=int(datetime.now(timezone.utc).timestamp())
        if now-after>=alarm["Period"]*alarm["EvaluationPeriods"] and beat>=after and 0<=now-beat<=90 and alarm["StateValue"]=="OK":
            break
        time.sleep(5)
    else:
        raise RuntimeError("Fresh scheduled watchdog health remains unverified")
    proof={"at":datetime.now(timezone.utc).isoformat(),"status":"PASS","watchdog":arn,"digest":image["digest"],
           "retained_watchdog":inherited["watchdog"],"worker":worker,"heartbeat":beat,"alarm":alarm["StateValue"],
           "template_sha256":sha256(core.encode(expected)).hexdigest()}
    core.save(PROOF,proof)
    print(json.dumps(proof))


def main():
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("operation",choices=("project","preflight","stage","execute","verify"))
    step=parser.parse_args().operation
    image=local_inputs()
    baseline=json.loads(BASE.read_bytes())
    if step=="project":
        file=RELEASE/"local-template-preview-v2.json"
        core.save(file,project(baseline,image))
        print(json.dumps({"resources":500,"template_sha256":sha256(file.read_bytes()).hexdigest()}))
        return
    core.RELEASE=RELEASE
    core.JOURNAL=RELEASE/"journal"
    core.MUTATION=MUTATION
    core.DIRECT={WATCHDOG,core.WATCH_VERSION}
    core.DEPENDENT={"AdaptiveWatchdogAsyncInvokeConfig","AdaptiveWatchdogSchedulePermission","WatchdogScheduleC50FCB48",
                    core.WATCHDOG_PERMISSION}
    core.RETAINED_REPLACEMENTS={core.WATCH_VERSION}
    deploy=core.assume("deploy-role")
    if step=="verify":
        verify(image,deploy,baseline)
        return
    stack,budgets=preflight(deploy,baseline)
    if step=="preflight":
        print(json.dumps({"status":"PASS","budgets":budgets,"resources":500}))
    elif step=="stage":
        stage(stack,baseline,image,budgets)
    else:
        core.review_and_execute(deploy,baseline)


if __name__=="__main__":
    main()
