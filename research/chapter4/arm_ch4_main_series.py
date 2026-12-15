"""Reconcile and arm the exact full-study release once after cloud qualification."""
from argparse import ArgumentParser
from datetime import datetime, timezone
from decimal import Decimal
from hashlib import sha256
import json

from archive_ch4_broker_qualification import HERE, PACKAGE, record
from ch4_release_binding import broker_arn, deployment as release_deployment, qualified
from chapter4_main_order import ordered_main_runs
from deploy_s8_candidate import ACCOUNT, CLUSTER, CONTROL, WATCH_ALARM, aws, item, require
from run_study import broker, study_environment


TECH=HERE/"technical"
FENCE=TECH/"ch4-main-release"
BUDGETS=(("My Budget",15),("adaptive-rho-dev-monthly-5usd",150),("AdaptiveRhoPlatform-Monthly-20USD",150))


def prepare():
    scope_bytes=(PACKAGE/"study-scope.json").read_bytes()
    scope=json.loads(scope_bytes)
    cost=json.loads((HERE/"protocol/ch4-main-release-cost-scenarios.json").read_bytes())
    require(cost["scope_sha256"]=="sha256:"+sha256(scope_bytes).hexdigest(),"Cost carries a different frozen study scope")
    optimized=release_deployment()
    require(optimized["status"]=="PASS" and optimized["alarm"]=="OK","Watchdog release verification differs")
    function=aws("lambda","get-function","--function-name",optimized["watchdog"])
    require(function["Code"]["ResolvedImageUri"].endswith("@"+optimized["digest"]),"Live watchdog image drift")
    targets=aws("events","list-targets-by-rule","--rule","adaptive-rho-dev-execution-watchdog-tick")["Targets"]
    require(len(targets)==1 and targets[0]["Arn"]==optimized["watchdog"],"Scheduled watchdog drift")
    plans=[(kind,ordered_main_runs(scope,kind)) for kind in ("S6","S7","S8")]
    deployment=aws("ecs","describe-task-definition","--task-definition",optimized["worker"])["taskDefinition"]
    image=deployment["containerDefinitions"][0]["image"].rsplit("@",1)[1]
    witnesses=list(qualified(scope,optimized["worker"],image))
    has_solution=any(witness["count"].get("solved",0)>0 for witness in witnesses)
    require(has_solution,"Cloud qualification contains no independently verified solution")
    env=study_environment()
    state=item(CONTROL,"STATE",env)
    require(state.get("active")=={"S":"none"} and 0<int(state["qualification_held"]["N"])<=2_000_000,
            "The study is active or qualification cost exceeds $2")
    require(item("EXECUTION_GLOBAL","CAPACITY",env)["active"]=={"N":"0"},"Worker capacity is occupied")
    cluster=aws("ecs","describe-clusters","--clusters",CLUSTER)["clusters"][0]
    require(cluster["status"]=="ACTIVE" and cluster["runningTasksCount"]==cluster["pendingTasksCount"]==0,
            "ECS is not idle")
    now=datetime.now(timezone.utc)
    heartbeat=int(item("WATCHDOG","HEALTH",env)["last_success"]["N"])
    require(0<=int(now.timestamp())-heartbeat<=90 and
            aws("cloudwatch","describe-alarms","--alarm-names",WATCH_ALARM)["MetricAlarms"][0]["StateValue"]=="OK",
            "No fresh scheduled watchdog health")
    periods=("2026-12","2027-01")
    current=now.strftime("%Y-%m")
    require(current in periods,"Study falls outside the broker's approved UTC months")
    budgets={}
    for name,limit in BUDGETS:
        budget=aws("budgets","describe-budget","--account-id",ACCOUNT,"--budget-name",name)["Budget"]
        reported=Decimal(budget["CalculatedSpend"]["ActualSpend"]["Amount"])
        require(Decimal(budget["BudgetLimit"]["Amount"])==limit and reported+Decimal("0.115")<limit,
                f"Current AWS Budget has insufficient headroom: {name}")
        budgets[name]={"reported":str(reported),"limit":limit}
    total_hold=sum(max(cost["broker_cost_micro_usd"][kind],row["hold_micro_usd"])
                   for kind,runs in plans for _,row in runs)
    carry=int(state["held"]["N"])
    require(total_hold+carry<=300_000_000,"Full remaining startup holds exceed $300")
    need=sum(row["reserve_micro_usd"] for _,runs in plans for _,row in runs)
    ledger={}
    for month in periods[periods.index(current):]:
        value=item("MONTH#"+month,"EXECUTION_RESERVATIONS",env)
        reserved=int(value.get("reserved_micro_usd",{}).get("N",0))
        cap=int(value.get("cap_micro_usd",{}).get("N",reserved))
        require(0<=reserved<=cap<=150_000_000,f"Monthly ledger state is outside scope: {month}")
        ledger[month]={"reserved":reserved,"current_cap":cap,"prospective_space_under_monthly_maximum":150_000_000-reserved}
    require(sum(month["prospective_space_under_monthly_maximum"] for month in ledger.values())>=need,
            "Frozen study cannot fit the remaining scoped monthly ledger windows")
    request={"op":"arm-main","task_definition":optimized["worker"],"cost_micro_usd":cost["broker_cost_micro_usd"]}
    expected={"worker":optimized["worker"],"image":image,"cost_micro_usd":cost["broker_cost_micro_usd"]}
    preflight={"at":now.isoformat(),"worker":optimized["worker"],"watchdog":optimized["watchdog"],
               "image":image,"budgets":budgets,"ledger":ledger,"new_reservation_micro_usd":need,
               "prospective_held_micro_usd":total_hold+carry,"latest_watchdog_heartbeat":heartbeat}
    return env,request,expected,preflight


def main():
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("operation",choices=("preflight","arm"))
    args=parser.parse_args()
    intent=FENCE/"arm-intent.json"
    ack=FENCE/"arm-ack.json"
    if args.operation=="arm" and (intent.exists() or ack.exists()):
        env=study_environment()
        previous=read_committed(item(CONTROL,"RELEASE",env))
        if ack.exists():
            expected=json.loads(ack.read_bytes())
        else:
            prepared=json.loads(intent.read_bytes())
            expected={"worker":prepared["request"]["task_definition"],"image":prepared["preflight"]["image"],
                      "cost_micro_usd":prepared["request"]["cost_micro_usd"]}
        require(previous==expected,"Prior arm intent requires read-only reconciliation")
        record(ack,previous)
        print(json.dumps({"status":"MAIN_ARMED_ADOPTED",**previous}))
        return
    env,request,expected,preflight=prepare()
    if args.operation=="preflight":
        print(json.dumps(preflight))
        return
    existing=item(CONTROL,"RELEASE",env)
    FENCE.mkdir(parents=True,exist_ok=True)
    if not existing:
        require(not intent.exists(),"Prior arm intent needs read-only reconciliation")
        record(intent,{"request":request,"preflight":preflight})
        answer=broker(broker_arn(),request)
        require(answer.get("status")=="MAIN_ARMED","Broker response did not confirm arm")
        existing=item(CONTROL,"RELEASE",env)
    observed=read_committed(existing)
    require(observed==expected,"Committed main release differs")
    record(ack,observed)
    print(json.dumps({"status":"MAIN_ARMED",**observed}))


def read_committed(existing):
    if not existing:
        return None
    return {"worker":existing["worker"]["S"],"image":existing["image"]["S"],
            "cost_micro_usd":{key:int(value["N"]) for key,value in existing["cost_micro_usd"]["M"].items()}}


if __name__=="__main__":
    main()
