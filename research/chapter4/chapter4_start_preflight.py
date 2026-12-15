"""Read the live period and budget counters before recording any main start intent."""
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
import time

from archive_ch4_broker_qualification import aws, retry_read
from broker import BUDGETS, DAY_MAX, MONTHS, MONTH_MAX, cap_and_hold, estimated_cost_micros
from make_template import ACCOUNT, CONTROL, TABLE
from run_study import aws_environment, broker, study_environment


# The broker retains its 90-second admission gate. Leave time for the final
# status read and the invocation to reach it before that heartbeat expires.
WATCHDOG_LAUNCH_MAX_AGE_S = 60


def read_main_status(version, experiment):
    request = {"op": "status", "experiment": experiment}
    return retry_read(lambda: broker(version, request),f"study status {experiment}")


def _item(pk,sk,env):
    row=aws("dynamodb","get-item","--table-name",TABLE.rsplit("/",1)[1],"--consistent-read","--key",
        json.dumps({"pk":{"S":pk},"sk":{"S":sk}}),env=env).get("Item",{})
    return {key:(int(value["N"]) if "N" in value else value["S"]) for key,value in row.items()
            if "N" in value or "S" in value}


def watchdog_age():
    heartbeat = _item("WATCHDOG", "HEALTH", study_environment()).get("last_success")
    if heartbeat is None:
        return None
    return int(datetime.now(timezone.utc).timestamp()) - heartbeat


def watchdog_ready(age):
    return age is not None and 0 <= age <= WATCHDOG_LAUNCH_MAX_AGE_S


def wait_for_watchdog():
    age = watchdog_age()
    if not watchdog_ready(age):
        print(json.dumps({"status":"WAITING_READ_ONLY_FOR_WATCHDOG","heartbeat_age_s":age}),flush=True)
    while not watchdog_ready(age):
        time.sleep(15)
        age = watchdog_age()
    return age


def next_boundary(now, period):
    if period=="day":
        return now.replace(hour=0,minute=0,second=0,microsecond=0)+timedelta(days=1)
    year, month=now.year,now.month
    return datetime(year+(month==12),month%12+1,1,tzinfo=timezone.utc)


def check(row, release, now):
    env=study_environment()
    source=aws_environment()
    month,day=now.strftime("%Y-%m"),now.strftime("%Y-%m-%d")
    if month not in MONTHS:
        raise RuntimeError("The broker's approved months are exhausted")
    state=_item(CONTROL,"STATE",env)
    if state.get("active")!="none" or _item("EXECUTION_GLOBAL","CAPACITY",env).get("active")!=0:
        raise RuntimeError("Study or worker capacity is occupied")
    periods=(_item(CONTROL,"COST#"+day,env),_item(CONTROL,"COST#"+month,env))
    monthly=_item("MONTH#"+month,"EXECUTION_RESERVATIONS",env)
    budgets=[]
    for name in BUDGETS:
        budget=aws("budgets","describe-budget","--account-id",ACCOUNT,"--budget-name",name,env=source)["Budget"]
        actual,limit=budget["CalculatedSpend"]["ActualSpend"],budget["BudgetLimit"]
        if actual["Unit"]!="USD" or limit["Unit"]!="USD":
            raise RuntimeError("AWS Budget currency differs")
        budgets.append((actual["Amount"],limit["Amount"]))
    end=now+timedelta(seconds=1500 if row["deadline_seconds"]==900 else 900)
    established={"day":day,"month":month,"budgets":budgets,"held":state["held"],
                  "ledger":monthly,"scope_hold":release["cost_micro_usd"][row["kind"]]}
    if end.strftime("%Y-%m")!=month:
        return established,"month"
    try:
        limits=cap_and_hold(row,release,state,periods[1],periods[0],monthly,budgets,False)
        return established|{"prospective":limits},None
    except ValueError as error:
        if str(error)=="AWS daily or monthly headroom exhausted":
            hold=max(row["hold_micro_usd"],release["cost_micro_usd"][row["kind"]])
            blocked=[]
            for (actual,limit), logged, ceiling in zip(budgets,(periods[0],periods[1],periods[1]),(DAY_MAX,MONTH_MAX,MONTH_MAX)):
                observed=estimated_cost_micros(Decimal(actual))
                used=max(observed,logged.get("baseline",observed)+logged.get("held",0))
                blocked.append(used+hold>min(ceiling,estimated_cost_micros(Decimal(limit))))
            return established|{"reason":str(error)},"month" if any(blocked[1:]) else "day"
        if str(error)=="internal monthly ledger refuses admission" and 0<=monthly.get("reserved_micro_usd",0)<=MONTH_MAX:
            return established|{"reason":str(error)},"month"
        raise


def wait_for_headroom(row,release):
    prior=None
    while True:
        now=datetime.now(timezone.utc)
        observed, blocked=check(row,release,now)
        if not blocked:
            age=watchdog_age()
            if watchdog_ready(age):
                return observed|{"watchdog_heartbeat_age_s":age}
            wait_for_watchdog()
            continue  # Refresh the financial snapshot after a watchdog wait.
        next_period=next_boundary(now,blocked)
        if next_period.strftime("%Y-%m") not in MONTHS:
            raise RuntimeError(f"Remaining approved periods cannot fund this run: {json.dumps(observed)}")
        if prior!=next_period:
            print(json.dumps({"status":"WAITING_READ_ONLY_FOR_HEADROOM","resume_at":next_period.isoformat(),
                              "observed":observed}),flush=True)
            prior=next_period
        time.sleep(max(1,min(60,(next_period-datetime.now(timezone.utc)).total_seconds())))
