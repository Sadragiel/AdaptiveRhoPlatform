"""Resume the frozen main study after the exact repaired broker is published."""
from argparse import ArgumentParser
import json
from pathlib import Path
from zipfile import ZipFile
from hashlib import sha256
from base64 import b64encode

from archive_ch4_broker_qualification import HERE, PACKAGE
from ch4_release_binding import broker_arn, qualified
from continue_ch4_study import run, output
from deploy_s8_candidate import assume, aws, require
from make_template import STACK

PROOF = HERE / "technical/ch4-s8-late-final-lane-deployment.json"


def main():
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("repository",type=Path)
    args=parser.parse_args()
    stack=aws("cloudformation","describe-stacks","--stack-name",STACK,env=assume("deploy-role"))["Stacks"][0]
    require(stack["StackStatus"]=="UPDATE_COMPLETE","Broker admin stack is not settled")
    actual={line["OutputKey"]:line["OutputValue"] for line in stack["Outputs"]}
    with ZipFile(HERE/"technical/ch4-s8-late-lane-admin.zip") as archive:
        code=archive.read("ch4-s8-late-lane-admin/admission-repair.zip")
    expected=b64encode(sha256(code).digest()).decode()
    version=actual["BrokerVersionArn"]
    conf=aws("lambda","get-function-configuration","--function-name",version)
    require(conf.get("CodeSha256")==expected,"Exact repaired broker administrator action is still required")
    run("verify_ch4_late_lane_broker.py",version)
    assert broker_arn()==version
    receipt=json.loads(PROOF.read_bytes())
    scope=json.loads((PACKAGE/"study-scope.json").read_bytes())
    assert len(list(qualified(scope,receipt["worker"],receipt["worker_image"])))==9
    run("arm_ch4_main_series.py","arm")
    run("run_ch4_main_fixed_series.py","S6")
    run("run_ch4_main_fixed_series.py","S7")
    run("run_ch4_main_s8_series.py",args.repository.resolve())
    run("export_ch4_aws_results.py",HERE/"cloud-results","--final")
    output("ALL_FROZEN_MAIN_SERIES_AND_EXPORTS_VERIFIED")


if __name__=="__main__":
    main()
