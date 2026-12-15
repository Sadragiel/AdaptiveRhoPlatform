"""Continue the approved study after the current S8 qualification has closed."""
from argparse import ArgumentParser
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from archive_ch4_broker_qualification import HERE, PACKAGE
from deploy_ch4_cost_watchdog import PROOF, RELEASE
from run_s8_qualification import TERMINAL_FAIL


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def output(status,**evidence):
    print(json.dumps({"at":timestamp(),"status":status,**evidence}),flush=True)


def wait_for_qualification():
    scope=json.loads((PACKAGE/"study-scope.json").read_bytes())
    paths=[HERE/"technical/ch4-s8-aws-qualification"/id for id in scope["package_qualification_ids"]]
    prior=None
    last_change=time.monotonic()
    while True:
        verified=0
        active=[]
        for path in paths:
            terminal=path/"terminal.json"
            received=path/"close-ack.json"
            if terminal.exists():
                result=json.loads(terminal.read_bytes())
                if result["status"] in TERMINAL_FAIL:
                    raise RuntimeError(f"Qualification terminal failure has to be reviewed: {path.name}")
            if received.exists():
                result=json.loads(received.read_bytes())
                if result["workflow"]!="SUCCEEDED" or result["active"]!="none":
                    raise RuntimeError(f"Qualification was not safely closed: {path.name}")
                verified+=1
            elif (path/"start-intent.json").is_file():
                active.append(path)
        if verified==len(paths):
            output("QUALIFICATION_CLOSED",verified=verified)
            return
        if len(active)>1:
            raise RuntimeError("Qualification receipts disagree about the single active workflow")
        state=(verified,active[0].name if active else None)
        if state!=prior:
            output("WAITING_FOR_QUALIFICATION",completed=verified,total=len(paths),in_flight=state[1])
            prior=state
            last_change=time.monotonic()
        if active:
            last=max(path.stat().st_mtime for path in active[0].iterdir() if path.is_file())
            if time.time()-last>35*60:
                raise RuntimeError("Qualification journal is stale. Reconcile the active AWS workflow before continuing")
        elif time.monotonic()-last_change>35*60:
            raise RuntimeError("No qualification start appeared after the last close. Reconcile the qualification driver")
        time.sleep(25)


def run(script,*args):
    output("STEP_STARTED",script=script,arguments=list(map(str,args)))
    subprocess.run([sys.executable,str(HERE/script),*map(str,args)],check=True,cwd=HERE,
                   env=os.environ|{"PYTHONUTF8":"1"},stdin=subprocess.DEVNULL)
    output("STEP_VERIFIED",script=script,arguments=list(map(str,args)))


def main():
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("repository",type=Path)
    args=parser.parse_args()
    wait_for_qualification()
    if not PROOF.exists():
        watchdog="deploy_ch4_cost_watchdog.py"
        journal=RELEASE/"journal"
        if not (journal/"execute-intent.json").exists():
            run(watchdog,"preflight")
            if not (journal/"change-set-ack.json").exists():
                run(watchdog,"stage")
            run(watchdog,"execute")
        run(watchdog,"verify")
    run("arm_ch4_main_series.py","arm")
    run("run_ch4_main_fixed_series.py","S6")
    run("run_ch4_main_fixed_series.py","S7")
    run("run_ch4_main_s8_series.py",args.repository.resolve())
    output("ALL_FROZEN_MAIN_SERIES_VERIFIED")


if __name__=="__main__":
    main()
