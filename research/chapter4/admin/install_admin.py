#!/usr/bin/env python3
"""One-time admin bootstrap. Every owned bootstrap mutation has a durable receipt."""
import argparse
import base64
from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
from datetime import datetime, timezone

from make_template import (ACCOUNT, ASSETS, BUDGETS, CFN, CLUSTER, CONTROL, FUNCTION, HERE,
                           OPERATOR, OPERATOR_ARN, REGION, STACK, STUDY_OPERATOR, STUDY_OPERATOR_ARN,
                           TABLE, WORKFLOW, ZIP_KEY)


JOURNAL = HERE / "admin-journal"
BASELINES = (Decimal("5"), Decimal("24.19"), Decimal("50"))
TARGETS = (Decimal("15"), Decimal("150"), Decimal("150"))
ALARM = "adaptive-rho-dev-execution-watchdog-errors"


def now():
    return datetime.now(timezone.utc)


def compact(data):
    return json.dumps(data, separators=(",", ":"), ensure_ascii=True)


def read(name):
    return json.loads((HERE / name).read_bytes())


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def aws(*args, absent=None):
    run = subprocess.run(["aws", *args, "--region", REGION, "--no-cli-pager", "--output", "json"],
        capture_output=True, text=True, env=os.environ | {"AWS_PAGER": "", "AWS_MAX_ATTEMPTS": "1",
            "AWS_IGNORE_CONFIGURED_ENDPOINT_URLS": "true", "AWS_CLI_AUTO_PROMPT": "off"})
    if run.returncode:
        if absent and re.search(absent, run.stderr):
            return None
        raise RuntimeError(run.stderr.strip())
    return json.loads(run.stdout) if run.stdout.strip() else {}


def journal(name, data):
    JOURNAL.mkdir(exist_ok=True)
    path = JOURNAL / (name + ".json")
    with path.open("x", encoding="utf-8") as receipt:
        receipt.write(compact({"at": now().isoformat(), "detail": data}) + "\n")
        receipt.flush()
        os.fsync(receipt.fileno())
    if hasattr(os, "O_DIRECTORY"):
        fd = os.open(JOURNAL, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def mutation(name, detail, action, observed):
    intent = JOURNAL / f"{name}-intent.json"
    ack = JOURNAL / f"{name}-ack.json"
    value = observed()
    if value is not None:
        if intent.exists() and not ack.exists():
            journal(name + "-ack", value)
        return value
    require(not intent.exists(), f"Uncertain mutation {name}; read-only reconciliation required")
    journal(name + "-intent", detail)
    action()
    for attempt in range(10):
        value = observed()
        if value is not None:
            break
        if attempt < 9:
            time.sleep(2)
    require(value is not None, f"Missing exact readback for {name}; only read-only reconciliation permitted")
    journal(name + "-ack", value)
    return value


def item(pk, sk):
    key = compact({"pk": {"S": pk}, "sk": {"S": sk}})
    return aws("dynamodb", "get-item", "--table-name", TABLE.rsplit("/",1)[1],
               "--consistent-read", "--key", key).get("Item", {})


def budgets():
    return [aws("budgets","describe-budget","--account-id",ACCOUNT,"--budget-name",name)["Budget"] for name in BUDGETS]


def stack():
    value = aws("cloudformation", "describe-stacks", "--stack-name", STACK, absent=r"ValidationError.*does not exist")
    return value["Stacks"][0] if value else None


def execution(id):
    return aws("stepfunctions","describe-execution","--execution-arn",
               WORKFLOW.replace(":stateMachine:", ":execution:") + ":" + id)


def verify_inline_quota(role, name, doc):
    names = aws("iam", "list-role-policies", "--role-name", role)["PolicyNames"]
    size = len(compact(doc))
    for current in names:
        existing = aws("iam", "get-role-policy", "--role-name", role, "--policy-name", current)["PolicyDocument"]
        if current == name:
            require(existing == doc, f"Existing IAM inline policy conflicts: {name}")
        else:
            size += len(compact(existing))
    require(size <= 10240, f"Existing role has no room for {name} ({size} non-whitespace characters)")


def policy_simulation(policy, actions, resource, txn=True, keyset=None, region=REGION):
    context = [{"ContextKeyName":"aws:RequestedRegion","ContextKeyType":"string","ContextKeyValues":[region]}]
    if txn:
        context.append({"ContextKeyName":"dynamodb:EnclosingOperation","ContextKeyType":"string","ContextKeyValues":["TransactWriteItems"]})
    if keyset is not None:
        context.append({"ContextKeyName":"dynamodb:LeadingKeys","ContextKeyType":"stringList","ContextKeyValues":keyset})
    results = aws("iam", "simulate-custom-policy", "--policy-input-list", compact(policy),
                  "--action-names", *actions, "--resource-arns", resource, "--context-entries", compact(context))["EvaluationResults"]
    require(len(results) == len(actions) and {row["EvalActionName"] for row in results} == set(actions), "IAM simulation incomplete")
    return all(row["EvalDecision"] == "allowed" for row in results), all(row["EvalDecision"] == "implicitDeny" for row in results)


def preflight(scope, template, expected_sha):
    require(aws("sts", "get-caller-identity")["Account"] == ACCOUNT, "Unexpected AWS account")
    require(now().strftime("%Y-%m") == "2026-12", "Initial S7 qualification is bound to the December ledger")
    require(len(template["Resources"]) <= 500, "Template exceeds AWS resource limit")
    aws("cloudformation", "validate-template", "--template-body", "file://" + str(HERE / "admission-template.json"))
    alarms = aws("cloudwatch","describe-alarms","--alarm-names",ALARM)["MetricAlarms"]
    require(len(alarms) == 1 and alarms[0]["StateValue"] == "OK", "Execution watchdog alarm is not OK")
    clusters = aws("ecs","describe-clusters","--clusters",CLUSTER)["clusters"]
    require(len(clusters)==1 and clusters[0]["status"] == "ACTIVE"
            and not clusters[0]["runningTasksCount"] and not clusters[0]["pendingTasksCount"], "ECS is not idle")
    require(item("EXECUTION_GLOBAL","CAPACITY").get("active",{}).get("N") == "0", "Global capacity is not released")
    health = int(item("WATCHDOG","HEALTH").get("last_success",{}).get("N","-1"))
    require(0 <= int(now().timestamp()) - health <= 90, "Watchdog heartbeat is stale")
    require(execution(scope["failed_scheduled_id"])["status"] == "FAILED", "Original scheduled run is not terminal FAILED")
    require(execution(scope["completed_static_id"])["status"] == "SUCCEEDED", "Original static run is not terminal SUCCEEDED")
    worker = aws("ecs", "describe-task-definition", "--task-definition", scope["recovery_task_definition"])["taskDefinition"]
    image = f"{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com/adaptive-rho-dev-workers@{scope['recovery_image']}"
    require(len(worker["containerDefinitions"]) == 1 and worker["containerDefinitions"][0]["image"] == image, "Recovery worker image changed")
    for host in ("coordinator", "reconciler"):
        config = aws("lambda", "get-function-configuration", "--function-name", f"adaptive-rho-dev-execution-{host}")
        require(config["LastUpdateStatus"] == "Successful" and config["Environment"]["Variables"]["WORKER_TASK_DEFINITION_ARN"] == worker["taskDefinitionArn"],
                f"Live {host} binding changed")
    first_state = item(CONTROL, "STATE")
    december = item("MONTH#2026-12", "EXECUTION_RESERVATIONS")
    if not first_state:
        require(december.get("cap_micro_usd") == {"N":"13191272"} and december.get("reserved_micro_usd") == {"N":"13082552"},
                "December ledger differs from the frozen baseline")
    january = item("MONTH#2027-01", "EXECUTION_RESERVATIONS")
    require(all("N" in field for name, field in january.items() if name in ("cap_micro_usd","reserved_micro_usd")),
            "January ledger uses an unsupported representation")
    require(aws("s3api", "get-bucket-versioning", "--bucket", ASSETS, "--expected-bucket-owner", ACCOUNT).get("Status") == "Enabled",
            "Bootstrap artifact bucket is not versioned")
    live_budgets = budgets()
    for index, (row, before, after) in enumerate(zip(live_budgets, BASELINES, TARGETS)):
        require(row["TimeUnit"] == ("DAILY" if index == 0 else "MONTHLY") and row["BudgetType"] == "COST"
                and row["BudgetLimit"]["Unit"] == "USD" and row["CalculatedSpend"]["ActualSpend"]["Unit"] == "USD"
                and not row.get("PlannedBudgetLimits")
                and Decimal(row["BudgetLimit"]["Amount"]) in (before, after)
                and 0 <= Decimal(row["CalculatedSpend"]["ActualSpend"]["Amount"]) < after, "Unexpected AWS Budget baseline")
    current = stack()
    if current:
        require(current["StackStatus"] in ("REVIEW_IN_PROGRESS","CREATE_IN_PROGRESS","CREATE_COMPLETE")
                and {p["ParameterKey"]: p["ParameterValue"] for p in current.get("Parameters", [])}.get("CodeSha256", expected_sha) == expected_sha,
                "Admission stack differs or is not in a recoverable create state")
        require((JOURNAL / "bootstrap-change-set-intent.json").exists(), "Existing stack has no local creation intent")
    origin = aws("iam", "get-role", "--role-name", OPERATOR)["Role"]
    require(origin["Arn"] == OPERATOR_ARN and not origin.get("PermissionsBoundary"),
            "Deployment role identity or permissions boundary changed")
    study_role = aws("iam", "get-role", "--role-name", STUDY_OPERATOR, absent=r"\(NoSuchEntity\)")
    require(not study_role or current, "Study operator role exists outside the package stack")
    properties = template["Resources"]["RuntimeCodeScope"]["Properties"]
    verify_inline_quota(CFN, properties["PolicyName"], properties["PolicyDocument"])
    broker = template["Resources"]["BrokerRole"]["Properties"]["Policies"][0]["PolicyDocument"]
    keys = [CONTROL,"MONTH#2026-12",f"ADMISSION#{scope['recovery_ids'][0]}",f"EXPERIMENT#{scope['recovery_ids'][0]}"]
    actions = ["dynamodb:PutItem", "dynamodb:UpdateItem"]
    require(policy_simulation(broker,actions,TABLE,keyset=keys)[0], "Admission transaction simulation denied")
    require(policy_simulation(broker,actions,TABLE,txn=False,keyset=keys)[1], "Standalone DynamoDB mutation simulated allowed")
    require(policy_simulation(broker,actions,TABLE,keyset=keys+["MONTH#2027-02"])[1], "Foreign ledger simulated allowed")
    require(policy_simulation(broker,actions,TABLE,keyset=keys+["EXECUTION_GLOBAL"])[1], "Capacity mutation simulated allowed")
    require(policy_simulation(broker,actions,TABLE,keyset=keys,region="us-west-2")[1], "Foreign region simulated allowed")
    return live_budgets


def immutable_zip(checksum):
    common_args = ["--bucket", ASSETS, "--key", ZIP_KEY, "--expected-bucket-owner", ACCOUNT]

    def inspect():
        obj = aws("s3api","head-object", *common_args,"--checksum-mode","ENABLED", absent=r"\(404\)|\(NotFound\)")
        if obj is None:
            return None
        version = obj.get("VersionId")
        require(version not in (None, "", "null") and obj.get("ChecksumSHA256") == checksum, "Bootstrap ZIP conflicts")
        exact = aws("s3api","head-object",*common_args,"--version-id",version,"--checksum-mode","ENABLED")
        require(exact["VersionId"] == version and exact.get("ChecksumSHA256") == checksum, "Pinned bootstrap ZIP readback differs")
        return {"version":version,"checksum":checksum}

    return mutation("bootstrap-zip", {"bucket":ASSETS,"key":ZIP_KEY,"checksum":checksum},
        lambda: aws("s3api","put-object",*common_args,"--body",str(HERE/"admission.zip"),
                    "--checksum-algorithm","SHA256","--checksum-sha256",checksum,"--if-none-match","*",
                    "--server-side-encryption","AES256"), inspect)["version"]


def reviewed_deploy(template, version, checksum):
    parameters = [{"ParameterKey":"CodeVersion","ParameterValue":version},
                  {"ParameterKey":"CodeSha256","ParameterValue":checksum}]
    name = "chapter4-bootstrap-" + hashlib.sha256(checksum.encode()).hexdigest()[:16]

    def read_change():
        result = aws("cloudformation", "describe-change-set", "--stack-name", STACK, "--change-set-name", name,
                     absent=r"\(ChangeSetNotFound\)|ValidationError.*does not exist")
        if result:
            require(result["ChangeSetName"] == name
                    and {p["ParameterKey"]:p["ParameterValue"] for p in result["Parameters"]}
                    == {p["ParameterKey"]:p["ParameterValue"] for p in parameters}, "Change set parameters differ")
            return {"id":result["ChangeSetId"],"stack_id":result["StackId"]}
        return None

    current = stack()
    if not current or current["StackStatus"] == "REVIEW_IN_PROGRESS":
        cs = mutation("bootstrap-change-set", {"name":name,"parameters":parameters},
            lambda: aws("cloudformation","create-change-set","--stack-name",STACK,"--change-set-name",name,
                    "--change-set-type","CREATE","--template-body","file://"+str(HERE/"admission-template.json"),
                    "--parameters",compact(parameters),"--capabilities","CAPABILITY_NAMED_IAM","--client-token",name), read_change)
        for _ in range(55):
            standard = aws("cloudformation","describe-change-set","--change-set-name",cs["id"])
            if standard["Status"] not in ("CREATE_PENDING","CREATE_IN_PROGRESS"):
                break
            time.sleep(3)
        detailed = aws("cloudformation","describe-change-set","--change-set-name",cs["id"],"--include-property-values")
        for view in (standard,detailed):
            require(view["Status"] == "CREATE_COMPLETE" and view["ExecutionStatus"] == "AVAILABLE" and not view.get("NextToken"),
                    "Change set view is not complete and executable")
            changes = {c["ResourceChange"]["LogicalResourceId"]: (c["ResourceChange"]["Action"], c["ResourceChange"]["ResourceType"])
                       for c in view["Changes"]}
            require(changes == {logical:("Add",resource["Type"]) for logical,resource in template["Resources"].items()},
                    "Unexpected stack resource mutation")
        original = aws("cloudformation","get-template","--change-set-name",cs["id"],"--template-stage","Original")["TemplateBody"]
        require((json.loads(original) if isinstance(original,str) else original) == template, "Change-set source template differs")

        def execution_started():
            state = stack()
            return state if state and state["StackStatus"] in ("CREATE_IN_PROGRESS","CREATE_COMPLETE") else None

        mutation("bootstrap-execute", {"id":cs["id"],"template_sha256":hashlib.sha256((HERE/"admission-template.json").read_bytes()).hexdigest()},
                 lambda: aws("cloudformation","execute-change-set","--change-set-name",cs["id"],"--client-request-token",name),
                 execution_started)
    for _ in range(120):
        current = stack()
        require(current and current["StackStatus"] in ("CREATE_IN_PROGRESS","CREATE_COMPLETE"), "Bootstrap stack requires reconciliation")
        if current["StackStatus"] == "CREATE_COMPLETE":
            break
        time.sleep(5)
    require(current["StackStatus"] == "CREATE_COMPLETE", "Bootstrap stack still in progress; use read-only reconciliation")
    values = {p["ParameterKey"]:p["ParameterValue"] for p in current["Parameters"]}
    require(values == {row["ParameterKey"]: row["ParameterValue"] for row in parameters}, "Deployed bootstrap parameters differ")
    outputs = {output["OutputKey"]: output["OutputValue"] for output in current["Outputs"]}
    arn = outputs["BrokerVersionArn"]
    require(re.fullmatch(rf"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}:[1-9][0-9]*", arn), "Broker ARN is not version pinned")
    config = aws("lambda","get-function-configuration","--function-name",arn)
    require(config["CodeSha256"] == checksum and config["FunctionArn"] == arn and config["State"] == "Active",
            "Published broker readback differs")
    expected_role = template["Resources"]["StudyOperator"]["Properties"]
    role = aws("iam", "get-role", "--role-name", STUDY_OPERATOR)["Role"]
    require(outputs["StudyOperatorRoleArn"] == role["Arn"] == STUDY_OPERATOR_ARN
            and role["MaxSessionDuration"] == expected_role["MaxSessionDuration"]
            and role["AssumeRolePolicyDocument"] == expected_role["AssumeRolePolicyDocument"],
            "Study operator role identity, session duration or trust differs")
    require(not aws("iam", "list-attached-role-policies", "--role-name", STUDY_OPERATOR)["AttachedPolicies"],
            "Study operator role has an unexpected managed policy")
    p = expected_role["Policies"][0]
    require(aws("iam", "list-role-policies", "--role-name", STUDY_OPERATOR)["PolicyNames"] == [p["PolicyName"]],
            "Study operator inline policy inventory differs")
    expected = json.loads(compact(p["PolicyDocument"]).replace('{"Ref":"Published"}', compact(arn)))
    require(aws("iam","get-role-policy","--role-name",STUDY_OPERATOR,"--policy-name",p["PolicyName"])["PolicyDocument"] == expected,
            "Deployment evidence policy readback differs")
    p = template["Resources"]["RuntimeCodeScope"]["Properties"]
    require(aws("iam","get-role-policy","--role-name",CFN,"--policy-name",p["PolicyName"])["PolicyDocument"] == p["PolicyDocument"],
            "CloudFormation ZIP policy readback differs")
    return arn


def seed(scope):
    desired = {"pk":{"S":CONTROL},"sk":{"S":"STATE"},"profile":{"S":scope["profile"]},"active":{"S":"none"},
               "held":{"N":str(scope["initial_cost_hold_micro_usd"])},
               "qualification_held":{"N":str(scope["initial_qualification_hold_micro_usd"])},"retries":{"N":"0"}}

    def inspect():
        actual = item(CONTROL,"STATE")
        require(not actual or actual == desired, "Unexpected existing study state; use operator read-only reconciliation")
        return actual or None

    mutation("seed-study-state", desired, lambda: aws("dynamodb","put-item","--table-name",TABLE.rsplit("/",1)[1],
        "--item",compact(desired),"--condition-expression","attribute_not_exists(pk)"), inspect)


def configure_budgets(before):
    # Preserve time period, filters, metrics and notification settings. These are AWS alerts.
    for row, target in zip(before, TARGETS):
        name = row["BudgetName"]
        updated = {key:value for key,value in row.items()
                   if key not in ("CalculatedSpend","LastUpdatedTime","HealthStatus","PlannedBudgetLimits")}
        updated["BudgetLimit"] = {"Amount":str(target),"Unit":"USD"}

        def inspect():
            actual = aws("budgets","describe-budget","--account-id",ACCOUNT,"--budget-name",name)["Budget"]
            if Decimal(actual["BudgetLimit"]["Amount"]) == target:
                return {"name":name,"limit":str(target),"unit":"USD"}
            require(actual["BudgetLimit"] == row["BudgetLimit"], "Budget changed during preflight")
            return None

        mutation("budget-" + name.replace(" ","-"), {"name":name,"from":row["BudgetLimit"],"to":updated["BudgetLimit"]},
                 lambda: aws("budgets","update-budget","--account-id",ACCOUNT,"--new-budget",compact(updated)), inspect)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--apply", action="store_true", help="apply the locally verified one-time package")
    args = cli.parse_args()
    inventory = read("inventory.json")
    for file, digest in inventory.items():
        require(hashlib.sha256((HERE / file).read_bytes()).hexdigest() == digest, f"Artifact digest changed: {file}")
    scope, template = read("study-scope.json"), read("admission-template.json")
    checksum = base64.b64encode(bytes.fromhex(inventory["admission.zip"])).decode()
    before = preflight(scope, template, checksum)
    if not args.apply:
        print("PASS: Read-only administrator preflight; nothing applied")
        return
    version = immutable_zip(checksum)
    arn = reviewed_deploy(template,version,checksum)
    seed(scope)
    configure_budgets(before)
    print(compact({"status":"PASS","broker_version_arn":arn,"study_operator_role_arn":STUDY_OPERATOR_ARN,
                   "bootstrap_zip_version_id":version,"workflows_started":0}))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        raise SystemExit("STOP: " + str(error))
