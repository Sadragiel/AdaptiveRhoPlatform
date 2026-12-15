#!/usr/bin/env python3
"""Resume a qualification from cloud receipts using the version-pinned broker."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from make_template import ACCOUNT, FUNCTION, REGION, HERE, STUDY_OPERATOR_ARN


session = None


def aws_environment():
    return os.environ | {"AWS_MAX_ATTEMPTS":"1","AWS_IGNORE_CONFIGURED_ENDPOINT_URLS":"true","AWS_PAGER":""}


def study_environment():
    global session
    if session is None or (datetime.fromisoformat(session["Expiration"]) - datetime.now(timezone.utc)).total_seconds() < 60:
        call = subprocess.run(["aws","sts","assume-role","--role-arn",STUDY_OPERATOR_ARN,
            "--role-session-name","chapter4-study-operator","--duration-seconds","900","--region",REGION,
            "--output","json","--no-cli-pager"], text=True,capture_output=True,env=aws_environment())
        if call.returncode:
            raise RuntimeError(call.stderr.strip())
        session = json.loads(call.stdout)["Credentials"]
    env = aws_environment()
    for key in ("AWS_PROFILE", "AWS_DEFAULT_PROFILE"):
        env.pop(key, None)
    return env | {"AWS_ACCESS_KEY_ID":session["AccessKeyId"],"AWS_SECRET_ACCESS_KEY":session["SecretAccessKey"],
                  "AWS_SESSION_TOKEN":session["SessionToken"]}


def broker(arn, request):
    if not re.fullmatch(rf"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}:[1-9][0-9]*", arn):
        raise RuntimeError("Expected the version-qualified ARN printed by the administrator")
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "response.json"
        call = subprocess.run(["aws","lambda","invoke","--function-name",arn,"--region",REGION,
            "--no-cli-pager","--cli-read-timeout","130","--cli-binary-format","raw-in-base64-out",
            "--payload",json.dumps(request,separators=(",",":")),str(target)], text=True,capture_output=True,
            env=study_environment())
        if call.returncode:
            raise RuntimeError(call.stderr.strip() + "\nIf this was start or close, inspect status before acting.")
        meta, data = json.loads(call.stdout), json.loads(target.read_bytes())
        if meta.get("FunctionError") or meta.get("ExecutedVersion") != arn.rsplit(":",1)[1]:
            raise RuntimeError(f"Broker response requires review: {data.get('errorMessage','version mismatch')}")
        return data


def qualify_s7(arn, scope, reconciled_failure=None):
    expected = f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/{scope['recovery_task_definition']}"
    if reconciled_failure is not None:
        if reconciled_failure != scope["recovery_ids"][0] or arn.rsplit(":",1)[1] == "1":
            raise RuntimeError("Recovery requires the reviewed first S7 identity and a repaired broker version")
        replacements = {old:new for new,old in scope["recovery_fallbacks"].items()}
        failed = broker(arn,{"op":"status","experiment":reconciled_failure})
        follow = broker(arn,{"op":"status","experiment":replacements[reconciled_failure]})
        if failed["workflow"] not in ("FAILED","TIMED_OUT","ABORTED"):
            raise RuntimeError("First S7 workflow is not terminal")
        if failed["active"] == reconciled_failure:
            if follow["workflow"] != "ABSENT" or follow["phase"] is not None:
                raise RuntimeError("Recovery identity already has evidence; reconcile the existing run")
            broker(arn,{"op":"close","experiment":reconciled_failure})
        ids = [replacements.get(id,id) if id == reconciled_failure else id for id in scope["recovery_ids"]]
    else:
        ids = scope["recovery_ids"]
    for experiment in ids:
        def status():
            return broker(arn,{"op":"status","experiment":experiment})

        observed = status()
        if observed["workflow"] == "ABSENT":
            if observed["phase"] is not None or observed["active"] != "none":
                raise RuntimeError("Existing durable intent or active workflow requires read-only reconciliation")
            broker(arn,{"op":"start","experiment":experiment,"task_definition":expected})
        for _ in range(90):
            observed = status()
            if observed["workflow"] != "RUNNING":
                break
            time.sleep(15)
        if observed["workflow"] != "SUCCEEDED":
            raise RuntimeError(f"{experiment} is {observed['workflow']}. Capture terminal evidence and review the same contract before any new identity.")
        for _ in range(12):   # Poll proof and idle state only. Close is issued at most once.
            try:
                proof = broker(arn,{"op":"proof","experiment":experiment})
                break
            except RuntimeError as error:
                if "global worker capacity not released" not in str(error) and "ECS workload is not idle" not in str(error):
                    raise
                time.sleep(10)
        else:
            raise RuntimeError("Tasks did not settle before the observation bound")
        if observed["active"] == experiment:
            broker(arn,{"op":"close","experiment":experiment})
        print(json.dumps(proof),flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("broker_version_arn")
    cli.add_argument("operation",choices=("qualify-s7","request"))
    cli.add_argument("request",nargs="?")
    cli.add_argument("--reconciled-failure")
    opts = cli.parse_args()
    try:
        if opts.operation == "qualify-s7":
            qualify_s7(opts.broker_version_arn,json.loads((HERE/"study-scope.json").read_bytes()),opts.reconciled_failure)
        else:
            print(json.dumps(broker(opts.broker_version_arn,json.loads(opts.request))))
    except Exception as err:
        raise SystemExit("STOP: " + str(err))
