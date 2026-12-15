"""Compute the conditionally releasable Chapter 4 study budget."""
from argparse import ArgumentParser
from decimal import Decimal as D
from hashlib import sha256
import json
from pathlib import Path

from archive_ch4_broker_qualification import HERE, PACKAGE, record
from chapter4_main_order import ordered_main_runs


def quantify(sample):
    scope=json.loads((PACKAGE/"study-scope.json").read_bytes())
    assert sample["table"]["billing"]=="PAY_PER_REQUEST"
    assert sample["sample"] and max(s["bytes_serialized_ddb_json"] for s in sample["sample"].values())<=12*1024
    micros=D(1_000_000)
    # Rounded envelope rate and exact scoped trial deadlines. The existing
    # 45,000 microUSD overhead is a ledger item, not an AWS unit price.
    minutes={"S6":9,"S7":12,"S8":22}
    floors={"S6":55_000,"S7":57_000,"S8":114_500}
    rows, bytes_weighted, n_minutes = [], D(0), 0
    footprint=max(3_000_000,sample["table"]["bytes"])
    per_trial_growth=18*1024  # Includes markers and margin above the observed totals.
    for kind in ("S6","S7","S8"):
        runs=ordered_main_runs(scope,kind)
        n=len(runs)
        ticks=minutes[kind]*n
        growth=per_trial_growth*n
        bytes_weighted+=(D(footprint)+D(growth)/2)*ticks
        footprint+=growth
        n_minutes+=ticks
        reserve=sum(row["reserve_micro_usd"] for _,row in runs)
        rows.append({"suite":kind,"observations":n,"estimated_minutes_per_observation":minutes[kind],
            "planned_ledger_reservation_micro_usd":reserve,
            "worker_compute_and_ip_usd":str((reserve-45000*n)/micros),
            "broker_hold_micro_usd":sum(max(floors[kind],row["hold_micro_usd"]) for _,row in runs)})
    # Model continued scheduled traffic even if work is between batches.
    slack=4800
    bytes_weighted+=D(footprint)*slack
    n_minutes+=slack
    # Final held amount includes the prior $15 carried by the audited broker
    # and all qualification authorizations. No double-add of the live ledger.
    qualification=D("1.798840")
    carried_and_qualification=D(15)+qualification
    compute=sum(D(r["worker_compute_and_ip_usd"]) for r in rows)
    sfn=D(3000*16)*D("0.000025")
    scheduled_lambda=D(n_minutes)*(D(".5")*55+D(".25")*50)*D("0.0000166667")
    rows_calls_logs= D(10)
    incident_slack=D(20)
    scenarios={}
    for scans in (2,3):
        ddb=bytes_weighted/4096*scans*D(".125")/micros
        scenarios[str(scans)]={"scheduled_read_usd":str(ddb.quantize(D(".000001"))),
            "total_with_prior_qualification_and_contingencies_usd":str(
                (ddb+compute+sfn+scheduled_lambda+rows_calls_logs+incident_slack+carried_and_qualification).quantize(D(".000001")))}
    gate=(sum(r["broker_hold_micro_usd"] for r in rows)/micros+carried_and_qualification)
    conditional=D(scenarios["2"]["total_with_prior_qualification_and_contingencies_usd"])
    assert conditional<=gate<=D(300)
    return {"status":"CONDITIONAL_REQUIRES_TWO_SCAN_WATCHDOG_AND_ALL_QUALIFICATIONS",
        "scope_sha256":"sha256:"+sha256((PACKAGE/"study-scope.json").read_bytes()).hexdigest(),
        "measurement_at":sample["at"],"rows":rows,"model_minutes":n_minutes,"of_which_contingency_minutes":slack,
        "model_new_table_bytes_per_observation":per_trial_growth,"model_end_table_bytes":footprint,
        "prices_usd":{"dynamodb_per_million_consistent_4KiB_reads":"0.125","stepfunctions_per_transition":"0.000025",
            "lambda_per_gib_second":"0.0000166667","ecs_and_ipv4_micro_usd_per_worker_second_rounded":"18"},
        "main_worker_usd":str(compute),"step_functions_usd":str(sfn),"scheduled_lambda_timeout_model_usd":str(scheduled_lambda),
        "writes_queue_logging_delivery_allowance_usd":str(rows_calls_logs),"incident_repair_repeat_allowance_usd":str(incident_slack),
        "retained_prior_and_qualification_held_usd":str(carried_and_qualification),
        "by_full_scans_per_minute":scenarios,"broker_cost_micro_usd":floors,
        "broker_total_upper_planned_usd":str(gate),"approved_upper_usd":"300",
        "ledger_new_cumulative_reservations_micro_usd":sum(r["planned_ledger_reservation_micro_usd"] for r in rows),
        "pricing_sources":["https://aws.amazon.com/dynamodb/pricing/","https://aws.amazon.com/step-functions/pricing/",
            "https://aws.amazon.com/lambda/pricing/","https://aws.amazon.com/fargate/pricing/","https://aws.amazon.com/vpc/pricing/"],
        "read_limitations":"Measured item growth for exact terminal samples. Full Scan and CloudWatch RCU/WCU were denied to the deployment actor.",
        "release_preconditions":["Qualification proofs pinned to the current worker image","Exact deployed two-scan profile and scheduled health",
            "Fresh AWS Budgets, rolling holds, ledger capacity by month and idle study lock",
            "Stop if measured byte growth, throughput, or current cost would exceed the working projection"],
        "period_note":"The broker is scoped to Dec 2026 and Jan 2027 UTC and checks daily and monthly headroom at each start."}


if __name__=="__main__":
    parser=ArgumentParser(description=__doc__)
    parser.add_argument("sample",type=Path)
    parser.add_argument("destination",type=Path)
    args=parser.parse_args()
    report=quantify(json.loads(args.sample.read_bytes()))
    record(args.destination,report)
    print(json.dumps(report,indent=2))
