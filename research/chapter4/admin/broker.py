"""Immutable admission gate. The operator has no broker update or ledger write rights."""
from datetime import datetime, timezone
import base64
import hashlib
import json
from decimal import Decimal
from pathlib import Path
import re
import time


TOTAL = 300_000_000
QUAL = 2_000_000
MONTH_MAX = 150_000_000
DAY_MAX = 15_000_000
RETRY_MAX = 600
MONTHS = frozenset(("2026-12", "2027-01"))
TERMINAL = frozenset(("SUCCEEDED", "FAILED", "TIMED_OUT", "ABORTED"))
TABLE = "adaptive-rho-dev-control-metadata"
CONTROL = "RESEARCH#CH4-20261208"
REGION = "us-east-1"
BUDGETS = ("My Budget", "adaptive-rho-dev-monthly-5usd", "AdaptiveRhoPlatform-Monthly-20USD")


def ensure(condition, message):
    if not condition:
        raise ValueError(message)


def canonical(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()


def sha(raw):
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def load(scope, experiment):
    ensure(isinstance(experiment, str) and re.fullmatch(r"v2-(?:ch4[qr]|medium-s7q)-[a-z0-9-]+", experiment), "unapproved identity")
    if experiment in scope["runs"]:
        return scope["runs"][experiment], None
    parent = scope.get("recovery_fallbacks", {}).get(experiment)
    if parent:
        return scope["runs"][parent], parent
    original = experiment.removesuffix("-x1")
    ensure(experiment != original and original in scope["runs"] and scope["runs"][original]["kind"] != "S7Q",
           "identity absent from frozen study")
    return scope["runs"][original], original


def input_bytes(scope, row):
    payload = dict(row["input"])
    if row["kind"] in ("S8", "S8Q"):
        payload["documents"] = scope["condition_documents"][str(payload["condition"])]
    raw = canonical(payload)
    ensure(0 < len(raw) <= 120_000 and sha(raw) == row["configuration_sha256"], "frozen input corrupt")
    return raw


def validate_request(event):
    ensure(type(event) is dict and event.get("op") in ("status", "close", "start", "proof", "arm-main"), "unknown operation")
    fields = {"status": {"op", "experiment"}, "close": {"op", "experiment"}, "proof": {"op", "experiment"},
              "start": {"op", "experiment", "task_definition"},
              "arm-main": {"op", "task_definition", "cost_micro_usd"}}[event["op"]]
    ensure(set(event) == fields, "unexpected request fields")


def choose_hold(row, release):
    if row["group"] == "qualification":
        return row["hold_micro_usd"]
    ensure(isinstance(release, dict), "main-study gate is closed")
    return max(row["hold_micro_usd"], int(release["cost_micro_usd"][row["kind"]]))


def estimated_cost_micros(amount):
    cents = Decimal(str(amount)) * 1_000_000
    ensure(cents.is_finite() and cents >= 0, "invalid AWS cost readback")
    return int(cents.to_integral_value(rounding="ROUND_CEILING"))


def cap_and_hold(row, release, study, month_study, day_study, month, budgets, retry):
    hold = choose_hold(row, release)
    new_cost = int(study["held"]) + hold
    qual = int(study["qualification_held"]) + (hold if row["group"] == "qualification" else 0)
    retries = int(study["retries"]) + int(bool(retry))
    ensure(new_cost <= TOTAL and qual <= QUAL and retries <= RETRY_MAX, "task budget, qualification budget or retry limit exhausted")
    ensure(len(budgets) == 3, "missing required AWS budgets")
    for (actual, limit), used, maximum in zip(budgets, (day_study, month_study, month_study), (DAY_MAX, MONTH_MAX, MONTH_MAX)):
        observed = estimated_cost_micros(actual)
        logged = int(used.get("held", 0))
        baseline = int(used.get("baseline", observed))
        ensure(max(observed, baseline + logged) + hold <= min(estimated_cost_micros(limit), maximum), "AWS daily or monthly headroom exhausted")
    reserved = int(month.get("reserved_micro_usd", 0))
    cap = int(month.get("cap_micro_usd", 0))
    need = reserved + row["reserve_micro_usd"]
    runtime_cap = 28_000_000 if row["kind"] == "S7Q" else MONTH_MAX
    ensure(0 <= reserved <= runtime_cap and 0 <= cap <= runtime_cap and need <= runtime_cap,
           "internal monthly ledger refuses admission")
    return {"hold": hold, "held": new_cost, "qualification_held": qual, "retries": retries,
            "internal_next": need, "cap_next": max(4_000_000, cap, need)}


def envelope(row, image, now):
    workers, deadline = row["workers"], row["deadline_seconds"]
    ensure(workers in (1, 2) and deadline in (180, 300, 900), "invalid approved worker bounds")
    ensure((deadline == 900) == (row["kind"] in ("S8", "S8Q")), "package wall-clock envelope used outside S8")
    e = {"version":"14A.1","region":REGION,"environment":"dev","imageDigest":image,
         "maxTaskStarts":workers,"maxConcurrentTasks":workers,"taskDeadlineSeconds":deadline,
         "stopGraceSeconds":20,"vcpu":1,"memoryGiB":2,"overheadMicroUsd":45000,"maximumMicroUsd":100000}
    rates = {"id":"ch4-research-rounded-v1","validUntilEpochSeconds":now+2400,
             "cpuMicroUsdPerSecond":12,"memoryMicroUsdPerGiBSecond":2,"ipv4MicroUsdPerSecond":2}
    wire = ["watchdog-lag-60s-v1","14A.1",REGION,"dev",image,workers,workers,deadline,20,1,2,45000,100000,
            rates["id"],rates["validUntilEpochSeconds"],12,2,2]
    ensure(row["reserve_micro_usd"] == 45000 + workers*(deadline+80)*18, "reserve disagrees with runtime envelope")
    return e, rates, hashlib.sha256(json.dumps(wire, separators=(",", ":")).encode()).hexdigest()


class Service:
    def __init__(self, scope, account, clients, ser, des):
        self.scope, self.account, self.clients = scope, account, clients
        self.ser, self.des = ser, des
        self.table, self.bucket = TABLE, f"adaptive-rho-dev-artifacts-{account}-{REGION}"
        self.cluster = f"arn:aws:ecs:{REGION}:{account}:cluster/adaptive-rho-dev-execution"
        self.workflow = f"arn:aws:states:{REGION}:{account}:stateMachine:adaptive-rho-dev-execution-smoke"

    def av(self, doc):
        return {key: self.ser(value) for key, value in doc.items()}

    def get(self, pk, sk):
        reply = self.clients["dynamodb"].get_item(TableName=self.table, Key=self.av({"pk":pk,"sk":sk}), ConsistentRead=True)
        return {key: self.des(value) for key, value in reply.get("Item", {}).items()}

    def execution_arn(self, id):
        return f"arn:aws:states:{REGION}:{self.account}:execution:adaptive-rho-dev-execution-smoke:{id}"

    def execution(self, id):
        states = self.clients["stepfunctions"]
        try:
            return states.describe_execution(executionArn=self.execution_arn(id))
        except states.exceptions.ExecutionDoesNotExist:
            return {}

    def ensure_idle(self, now):
        now_health = int(self.get("WATCHDOG", "HEALTH").get("last_success", -1))
        ensure(0 <= now - now_health <= 90, "watchdog heartbeat unavailable or stale")
        ensure(self.get("EXECUTION_GLOBAL", "CAPACITY").get("active") == 0, "global worker capacity not released")
        rows = self.clients["ecs"].describe_clusters(clusters=[self.cluster])
        found = rows.get("clusters", [])
        ensure(len(found) == 1 and not rows.get("failures") and found[0]["clusterArn"] == self.cluster
               and found[0]["status"] == "ACTIVE" and not found[0]["runningTasksCount"] and not found[0]["pendingTasksCount"],
               "ECS workload is not idle")

    def worker(self, task, recovery=False):
        root = f"arn:aws:ecs:{REGION}:{self.account}:task-definition/"
        ensure(type(task) is str and re.fullmatch(re.escape(root) + r"adaptive-rho-dev-worker:[1-9][0-9]*", task), "unapproved task definition")
        row = self.clients["ecs"].describe_task_definition(taskDefinition=task)["taskDefinition"]
        containers = row["containerDefinitions"]
        ensure(len(containers) == 1 and containers[0]["name"] == "worker" and row["taskDefinitionArn"] == task
             and row["status"] == "ACTIVE" and row["cpu"] == "1024" and row["memory"] == "2048" and row["networkMode"] == "awsvpc"
             and containers[0].get("stopTimeout") == 20, "worker definition differs from approved execution envelope")
        image = containers[0]["image"]
        expected = f"{self.account}.dkr.ecr.{REGION}.amazonaws.com/adaptive-rho-dev-workers@"
        ensure(image.startswith(expected) and re.fullmatch(r"sha256:[0-9a-f]{64}", image.removeprefix(expected)), "worker image not immutable")
        image = image.removeprefix(expected)
        if recovery:
            ensure(task == root + self.scope["recovery_task_definition"] and image == self.scope["recovery_image"],
                   "original qualification worker binding changed")
        else:
            ensure(containers[0].get("dockerLabels", {}).get("adaptive.rho.research.profile") == self.scope["profile"],
                   "S8/main worker release is not qualified in the execution stack")
        for runtime in ("coordinator", "reconciler"):
            info = self.clients["lambda"].get_function_configuration(FunctionName=f"adaptive-rho-dev-execution-{runtime}")
            ensure(info["LastUpdateStatus"] == "Successful" and info["Environment"]["Variables"]["WORKER_TASK_DEFINITION_ARN"] == task,
                   f"{runtime} is not bound to the exact worker revision")
        return image

    def proven(self, id, historical_work=None, profile_image=None):
        current = self.execution(id)
        ensure(current.get("status") == "SUCCEEDED" and current.get("stateMachineArn") == self.workflow, f"qualification incomplete: {id}")
        output = json.loads(current["output"])
        ensure(output["experiment_id"] == id and re.fullmatch(r"sha256:[0-9a-f]{64}", output["configuration_hash"]), "foreign output")
        ref = output["artifact"]
        prefix = f"jobs/execution/{id}/{output['configuration_hash'][7:]}/objects/"
        result = self.pinned_json(ref, prefix)
        ensure(result["experiment_id"] == id and result["configuration_hash"] == output["configuration_hash"], "result binding mismatch")
        if id.startswith("v2-medium-s7q-"):
            trial = None if historical_work else load(self.scope, id)[0]
            expected = historical_work or trial["expected_work_sha256"]
            ensure(result["total_transitions"] == 12_288 and result["merged_work_sha256"] == expected
                   and result["image_digest"] == self.scope["recovery_image"]
                   and len(result["task_arns"]) == len(set(result["task_arns"])) == 2
                   and result["schema_version"] == "chapter4-fixed-study-phases.1"
                   and len(result["phases"]) == 3, "S7 proof differs")
            plan = trial["input"]["treatment"] if trial else "static-2"
            shard_counts = [1, 2, 1] if plan == "scheduled-1-2-1" else [2, 2, 2]
            ensure([len(phase["shards"]) for phase in result["phases"]] == shard_counts, "S7 lane cardinality differs")
            if trial:
                ensure(result["configuration_hash"] == trial["configuration_sha256"], "different S7 input binding")
        else:
            trial = load(self.scope, id)[0]
            ensure(result["schema_version"] == "chapter4-cloud-package-result.1" and result["model_sha256"] == self.scope["model_sha256"]
                   and result["image_digest"] == profile_image and result["task_slots"] == 64
                   and result["stop_verified"] is True and result["resource_released"] is True, "S8 evidence contract differs")
            ensure(result["control"] == ("stop-control" if trial.get("stop_control", False) else "package"), "S8 qualification control differs")
        return True

    def pinned_json(self, ref, prefix):
        ensure(re.fullmatch(r"sha256:[0-9a-f]{64}", ref["sha256"]) and ref["key"] == prefix + ref["sha256"][7:]
               and ref["versionId"] not in (None,"","null"), "unversioned or foreign result")
        row = self.clients["s3"].get_object(Bucket=self.bucket, Key=ref["key"], VersionId=ref["versionId"], ExpectedBucketOwner=self.account)
        ensure(row["VersionId"] == ref["versionId"] and 0 < row["ContentLength"] <= 1_000_000, "result artifact out of scope")
        raw = row["Body"].read(1_000_001)
        ensure(len(raw) == row["ContentLength"] == ref["bytes"] and sha(raw) == ref["sha256"], "result artifact integrity mismatch")
        return json.loads(raw)

    def qualified(self, ids, image=None):
        for original in ids:
            candidate = original
            current = self.execution(original)
            if current.get("status") in TERMINAL - {"SUCCEEDED"}:
                if original in self.scope["recovery_ids"]:
                    candidate = next(new for new, old in self.scope["recovery_fallbacks"].items() if old == original)
                else:
                    candidate = original + "-x1"
            self.proven(candidate, profile_image=image)

    def put_once(self, pk, sk, fields):
        return {"Put":{"TableName":self.table,"Item":self.av({"pk":pk,"sk":sk,**fields}),"ConditionExpression":"attribute_not_exists(pk)"}}

    def update(self, pk, sk, expression, condition, values, names=None):
        raw = {"TableName":self.table,"Key":self.av({"pk":pk,"sk":sk}),"UpdateExpression":expression,
               "ConditionExpression":condition,"ExpressionAttributeValues":self.av(values)}
        if names:
            raw["ExpressionAttributeNames"] = names
        return {"Update":raw}

    def txn(self, items):
        self.clients["dynamodb"].transact_write_items(TransactItems=items)

    def run(self, event, clock):
        validate_request(event)
        op = event["op"]
        now, month, day = int(clock.timestamp()), clock.strftime("%Y-%m"), clock.strftime("%Y-%m-%d")
        ensure(month in MONTHS, "study approval is outside its UTC month window")
        study = self.get(CONTROL, "STATE")
        ensure(study.get("profile") == self.scope["profile"], "study budget row absent")
        if op == "arm-main":
            ensure(study.get("active") == "none", "qualification workflow is still latched")
            self.ensure_idle(now)
            image = self.worker(event["task_definition"])
            self.proven(self.scope["completed_static_id"], historical_work=self.scope["completed_static_work"])
            self.qualified(self.scope["recovery_ids"])
            self.qualified(self.scope["package_qualification_ids"], image)
            estimates = event["cost_micro_usd"]
            ensure(type(estimates) is dict and set(estimates) == {"S6","S7","S8"}
                   and all(type(value) is int and 0 < value <= 500_000 for value in estimates.values()), "invalid per-run verified estimates")
            release = {"worker":event["task_definition"],"image":image,"cost_micro_usd":estimates}
            previous = self.get(CONTROL, "RELEASE")
            if previous:
                ensure(all(previous.get(field) == value for field, value in release.items()), "different release requires fresh scope review")
            else:
                future = sum(choose_hold(row,release) for row in self.scope["runs"].values() if row["group"] == "main")
                ensure(int(study["held"]) + future <= TOTAL, "measured main projection exceeds the entire approved budget")
                self.txn([self.put_once(CONTROL,"RELEASE",release)])
            return {"status":"MAIN_ARMED", **release}
        id = event["experiment"]
        row, original = load(self.scope, id)
        history = self.execution(id)
        marker = self.get(CONTROL, f"RUN#{id}")
        if op == "status":
            return {"experiment":id,"workflow":history.get("status","ABSENT"),"phase":marker.get("phase"),
                    "active":study["active"],"held_micro_usd":int(study["held"])}
        if op == "proof":
            ensure(row["group"] == "qualification" and marker, "proof requires a tracked qualification identity")
            self.ensure_idle(now)
            self.proven(id, profile_image=marker["image"])
            return {"experiment":id,"status":"PROOF_ACCEPTED","output":json.loads(history["output"])}
        if op == "close":
            ensure(history.get("status") in TERMINAL and marker, "known terminal execution required")
            self.ensure_idle(now)
            if study["active"] == id:
                self.txn([self.update(CONTROL,"STATE","SET active = :none","active = :id",{":id":id,":none":"none"})])
            else:
                ensure(study["active"] == "none", "different execution is active")
            return {"experiment":id,"status":history["status"],"capacity":0}
        ensure(not marker and not history and study.get("active") == "none", "existing intent or workload requires read-only reconciliation")
        ensure(not self.get(f"ADMISSION#{id}","STATE") and not self.get(f"EXPERIMENT#{id}","METADATA"), "experiment identity already registered")
        if original:
            previous = self.execution(original)
            ensure(previous.get("status") in TERMINAL - {"SUCCEEDED"}, "only an independently terminal technical failure can be retried")
        self.ensure_idle(now)
        recovery = row["kind"] == "S7Q"
        ensure(not recovery or month == "2026-12", "the pinned S7 qualification identities belong to December")
        release = self.get(CONTROL,"RELEASE") if row["group"] == "main" else None
        if row["group"] == "main":
            ensure(release and release["worker"] == event["task_definition"], "main study has no qualified release binding")
        elif not recovery:
            self.qualified(self.scope["recovery_ids"])
        image = self.worker(event["task_definition"], recovery)
        if release:
            ensure(image == release["image"], "main-study image drift")
        result = self.start(id, row, image, event["task_definition"], release, study, month, day, now, bool(original))
        return result

    def start(self, id, row, image, task, release, study, month, day, now, retry):
        policy_month = self.get(CONTROL, "COST#"+month)
        policy_day = self.get(CONTROL, "COST#"+day)
        provider = []
        for budget in BUDGETS:
            data = self.clients["budgets"].describe_budget(AccountId=self.account, BudgetName=budget)["Budget"]
            actual, limit = data["CalculatedSpend"]["ActualSpend"], data["BudgetLimit"]
            ensure(actual["Unit"] == limit["Unit"] == "USD", "non-USD budget outside approval")
            provider.append((actual["Amount"],limit["Amount"]))
        monthly = self.get("MONTH#"+month,"EXECUTION_RESERVATIONS")
        limits = cap_and_hold(row,release,study,policy_month,policy_day,monthly,provider,retry)
        raw = input_bytes(self.scope,row)
        fixed = row["configuration_sha256"]
        key = f"jobs/execution/{id}/{fixed[7:]}/objects/{fixed[7:]}"
        env,rates,envelope_hash = envelope(row,image,now)
        end = now + (1500 if row["deadline_seconds"] == 900 else 900)
        ensure(datetime.fromtimestamp(end,timezone.utc).strftime("%Y-%m") == month, "worker window crosses the UTC ledger month")

        def counter(period, previous, current):
            pk,sk = CONTROL, "COST#"+period
            if not previous:
                return self.put_once(pk,sk,{"held":limits["hold"],"baseline":estimated_cost_micros(current)})
            return self.update(pk,sk,"ADD held :delta","held = :before",{":delta":limits["hold"],":before":int(previous["held"])})

        self.txn([self.update(CONTROL,"STATE","SET active = :id, held = :h, qualification_held = :q, retries = :r",
                              "active = :none AND held = :before AND qualification_held = :bq AND retries = :br",
                              {":id":id,":none":"none",":h":limits["held"],":q":limits["qualification_held"],":r":limits["retries"],
                               ":before":int(study["held"]),":bq":int(study["qualification_held"]),":br":int(study["retries"])}),
                  counter(month,policy_month,max((row[0] for row in provider[1:]),key=Decimal)), counter(day,policy_day,provider[0][0]),
                  self.put_once(CONTROL,"RUN#"+id,{"phase":"INPUT_INTENT","key":key,"input_sha256":fixed,
                      "image":image,"reserve_micro_usd":row["reserve_micro_usd"],"hold_micro_usd":limits["hold"],"at":now})])
        saved = self.clients["s3"].put_object(Bucket=self.bucket, Key=key, Body=raw, IfNoneMatch="*", ExpectedBucketOwner=self.account,
            ServerSideEncryption="AES256", ChecksumSHA256=base64.b64encode(hashlib.sha256(raw).digest()).decode())
        artifact = {"key":key,"versionId":saved["VersionId"],"sha256":fixed,"bytes":len(raw)}
        ensure(artifact["versionId"] not in ("", "null", None), "bucket did not return an immutable version")
        checked = self.clients["s3"].get_object(Bucket=self.bucket, Key=key, VersionId=artifact["versionId"], ExpectedBucketOwner=self.account)
        ensure(checked["VersionId"] == artifact["versionId"] and checked["Body"].read(len(raw)+1) == raw, "pinned input readback differs")
        # The study lock and admission intent survive uncertainty in the external start call.
        if monthly:
            conditions = []
            values = {":next":limits["internal_next"],":cap":limits["cap_next"]}
            for attr, prefix in (("cap_micro_usd","cap"),("reserved_micro_usd","reserved")):
                if attr in monthly:
                    conditions.append(f"{attr} = :old_{prefix}")
                    values[f":old_{prefix}"] = int(monthly[attr])
                else:
                    conditions.append(f"attribute_not_exists({attr})")
            month_write = self.update("MONTH#"+month,"EXECUTION_RESERVATIONS","SET reserved_micro_usd = :next, cap_micro_usd = :cap",
                                      " AND ".join(conditions),values)
        else:
            month_write = self.put_once("MONTH#"+month,"EXECUTION_RESERVATIONS",{
                "reserved_micro_usd":limits["internal_next"],"cap_micro_usd":limits["cap_next"]})
        work = {"experimentId":id,"taskClass":"execution","configurationHash":fixed}
        admission = {"work":work,"envelope":env,"rates":rates,"deadline":end,"month":month,"clusterArn":self.cluster}
        self.txn([month_write,
                  self.put_once(f"ADMISSION#{id}","STATE", {"kind":"ADMISSION","admission":admission,
                      "envelope_hash":envelope_hash,"reserved_micro_usd":row["reserve_micro_usd"],"starts":0,"active":0,"cancelled":False,
                      "medium_calibration":{"schemaVersion":"medium-calibration-stage-a.1","taskDefinitionArn":task}}),
                  self.put_once(f"EXPERIMENT#{id}","METADATA",{"status":"EXECUTION_QUEUED","configuration_hash":fixed,
                      "execution_arn":self.execution_arn(id)}),
                  self.put_once(f"EXPERIMENT#{id}","INPUT#"+key.removesuffix("/objects/"+fixed[7:]),
                                {"schema_version":"1.0.0","experiment_id":id,"task_class":"execution",
                                 "configuration_hash":fixed,"artifact":artifact}),
                  self.update(CONTROL,f"RUN#{id}","SET #phase = :start, artifact = :ref","#phase = :prior",
                              {":start":"START_INTENT",":ref":artifact,":prior":"INPUT_INTENT"},{"#phase":"phase"})])
        readback = self.get(f"ADMISSION#{id}","STATE")
        registered = self.get(f"EXPERIMENT#{id}","INPUT#"+key.removesuffix("/objects/"+fixed[7:]))
        current_month = self.get("MONTH#"+month,"EXECUTION_RESERVATIONS")
        ensure(readback.get("admission") == admission and readback.get("envelope_hash") == envelope_hash
               and registered.get("artifact") == artifact
               and current_month.get("cap_micro_usd") == limits["cap_next"]
               and current_month.get("reserved_micro_usd") == limits["internal_next"], "admission readback differs")
        response = self.clients["stepfunctions"].start_execution(stateMachineArn=self.workflow,name=id,
                       input=json.dumps({"experiment_id":id,"configuration_hash":fixed},separators=(",", ":")))
        ensure(response["executionArn"] == self.execution_arn(id), "uncertain workflow identity")
        current = self.execution(id)
        ensure(current.get("executionArn") == response["executionArn"], "read-only workflow confirmation required")
        self.txn([self.update(CONTROL,f"RUN#{id}","SET #phase = :ack, workflow_arn = :arn","#phase = :start",
                              {":ack":"START_ACK",":arn":response["executionArn"],":start":"START_INTENT"},{"#phase":"phase"})])
        return {"experiment":id,"execution_arn":response["executionArn"],"artifact":artifact,"status":current["status"],"held_micro_usd":limits["hold"]}


def handler(event, context):
    import boto3
    from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
    from botocore.config import Config
    account = context.invoked_function_arn.split(":")[4]
    scope = json.loads(Path(__file__).with_name("study-scope.json").read_bytes())
    c = Config(retries={"total_max_attempts":1,"mode":"standard"},connect_timeout=3,read_timeout=10)
    clients = {service:boto3.client(service,region_name=REGION,config=c) for service in
               ("dynamodb","s3","stepfunctions","ecs","lambda","budgets")}
    return Service(scope,account,clients,TypeSerializer().serialize,TypeDeserializer().deserialize).run(event,datetime.now(timezone.utc))
