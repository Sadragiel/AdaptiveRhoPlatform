"""Reconcile the full frozen grid against the existing envelope and price bounds."""
from collections import Counter
import csv
from decimal import Decimal as D
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parent
grid_path = root / "protocol/aws-frozen-input-grid.csv"
with grid_path.open(encoding="utf-8", newline="") as source:
    grid = list(csv.DictReader(source))
with (root / "technical/s6-small-aws-qualification.csv").open(encoding="utf-8", newline="") as source:
    qualified = list(csv.DictReader(source))
live = json.loads((root / "technical/full-series-budget-readback.json").read_text(encoding="utf-8"))
metrics = json.loads((root / "technical/full-series-control-table-metrics.json").read_text(encoding="utf-8"))
inventory = json.loads((root / "protocol/full-series-capacity-audit.json").read_text(encoding="utf-8"))
assert len(qualified) == 4 and len(grid) == 3000
amount = Counter((row["block"], row["treatment"]) for row in grid)
counts = Counter(row["block"] for row in grid)
assert counts == {"S6": 600, "S7": 600, "S8": 1800}
assert amount[("S6", "workers-1")] == amount[("S6", "workers-2")] == 300
assert amount[("S7", "static-2")] == amount[("S7", "scheduled-1-2-1")] == 300
assert len({(r["block"], r["condition"], r["repeat"], r["treatment"]) for r in grid}) == 3000

USD = D(1_000_000)
ROUNDED_CPU_IP_RATE = 18  # 12 CPU + 2 per GB at 2 GB + 2 public IPv4, microUSD/s
APPROVED_OVERHEAD = 45_000  # exact current qualification envelope, per workflow
RUNTIME_MONTHLY_MAXIMUM = 28_000_000
reserved = int(live["ledger"]["reserved"])
cap = int(live["ledger"]["cap"])
assert reserved == cap

blocks = []
for block, deadline in [("S6", 180), ("S7", 180), ("S8", 600)]:
    # For both profiles at least two distinct workers start during a row.
    # This models workers retained across compatible phases; no relaunch costs are included.
    starts = counts[block] * 2 - (300 if block == "S6" else 0)
    assert starts == inventory["minimum_unique_task_starts_if_reusing_within_multi_phase_run"][block]
    billable_seconds_per_start = deadline + 60 + 20
    compute = starts * billable_seconds_per_start * ROUNDED_CPU_IP_RATE
    internal = compute + counts[block] * APPROVED_OVERHEAD
    blocks.append({"block": block, "rows": counts[block], "starts_assuming_retention": starts,
                   "seconds_per_start_including_stop_margin": billable_seconds_per_start,
                   "compute_ip_reserve_micro_usd": compute, "overhead_micro_usd": counts[block] * APPROVED_OVERHEAD,
                   "internal_reserve_micro_usd": internal,
                   "sequential_minutes_assumption": counts[block] * (billable_seconds_per_start + 120) // 60})

additional = sum(block["internal_reserve_micro_usd"] for block in blocks)
compute_ip = sum(D(block["compute_ip_reserve_micro_usd"]) for block in blocks) / USD
minutes = sum(block["sequential_minutes_assumption"] for block in blocks)
state_transitions = D(3000) * 200 * D("0.000025")
lambda_5_seconds = D(minutes) * (D("0.5") + D("0.25")) * 5 * D("0.0000166667")
lambda_timeout_ceiling = D(minutes) * (D("0.5") * 55 + D("0.25") * 50) * D("0.0000166667")

# Minute-rate schedules: legacy/adaptive inventory watchdog (two scans) and
# reconciler (one scan). This is a volume scenario, not a CloudWatch observation.
# Each study block's live-table footprint grows linearly across its own duration.
base_table_bytes = metrics["currentApproximateTable"]["bytes"]
wall_weighted_rows = D(0)
carried_rows = 0
scan_rate = D(3) / 4096 * D("0.125") / USD
for block in blocks:
    new = inventory["new_rows_if_admitting_each_run_without_terminal_cleanup"][block["block"]]
    block_minutes = block["sequential_minutes_assumption"]
    block_weighted_rows = (carried_rows + D(new) / 2) * block_minutes
    wall_weighted_rows += block_weighted_rows
    fargate = D(block["compute_ip_reserve_micro_usd"]) / USD
    workflow = D(block["rows"]) * 200 * D("0.000025")
    scans = block_weighted_rows * 1024 * scan_rate
    lambda_compute = D(block_minutes) * D("0.75") * 5 * D("0.0000166667")
    block.update({
        "fargate_ipv4_scenario_usd": str(fargate),
        "sfn_scenario_usd": str(workflow),
        "incremental_scan_scenario_1_kib_usd": str(scans.quantize(D(".000001"))),
        "scheduled_lambda_scenario_5_s_usd": str(lambda_compute.quantize(D(".000001"))),
        "scenario_subtotal_excluding_remaining_services_usd": str(
            (fargate + workflow + scans + lambda_compute).quantize(D(".000001"))),
    })
    carried_rows += new
baseline_scan = D(base_table_bytes) * minutes * scan_rate
scan_scenarios = []
for record_bytes in [512, 1024, 2048]:
    marginal_scan = wall_weighted_rows * record_bytes * scan_rate
    scan_scenarios.append({
        "assumed_mean_bytes_per_new_item": record_bytes,
        "incremental_scan_usd": str(marginal_scan.quantize(D(".000001"))),
        "existing_footprint_scan_usd_over_same_period": str(baseline_scan.quantize(D(".000001"))),
        "compute_ip_sfn_incremental_scan_and_lambda_scenario_usd":
            str((compute_ip + state_transitions + marginal_scan + lambda_5_seconds).quantize(D(".000001"))),
    })

sample_seconds = D(sum(int(row["billed_s_upper_estimate"]) for row in qualified))
repeat_projection = sample_seconds * 150 * ROUNDED_CPU_IP_RATE / USD
already_pending = 629_720
unallocated_before_deploy_and_retry_costs = 100_000_000 - already_pending - int(compute_ip * USD)
without_worker_reuse = compute_ip + D((3000 - 1200) * 260 * ROUNDED_CPU_IP_RATE
                                      + (9600 - 3600) * 680 * ROUNDED_CPU_IP_RATE) / USD
one_scan_1k = wall_weighted_rows * 1024 * scan_rate / 3
budgets = {item["name"]: item for item in live["budgets"]}
report = {
    "status": "NO_GO_CURRENT_ENVELOPE_AND_ACCESS",
    "aws_period": live["month"], "preflight_at": live["at"],
    "matrix_sha256": "sha256:" + hashlib.sha256(grid_path.read_bytes()).hexdigest(),
    "blocks": blocks, "observed_ledger_reserved_micro_usd": reserved,
    "observed_ledger_cap_micro_usd": cap, "observed_ledger_remaining_micro_usd": cap - reserved,
    "existing_runtime_ledger_max_micro_usd": RUNTIME_MONTHLY_MAXIMUM,
    "standalone_ledger_update": live["standaloneLedgerCapMutation"],
    "s6_alone_additional_reserve_micro_usd": blocks[0]["internal_reserve_micro_usd"],
    "s6_alone_required_cap_micro_usd": reserved + blocks[0]["internal_reserve_micro_usd"],
    "full_additional_reservation_micro_usd_at_current_overhead": additional,
    "full_required_cap_micro_usd_at_current_overhead": reserved + additional,
    "approved_additional_spend_ceiling_usd": "100.00",
    "aws_budgets_usd": {"daily": budgets["My Budget"]["limit"],
                       "dev_monthly": budgets["adaptive-rho-dev-monthly-5usd"]["limit"],
                       "account_monthly": budgets["AdaptiveRhoPlatform-Monthly-20USD"]["limit"]},
    "dev_forecast_usd": budgets["adaptive-rho-dev-monthly-5usd"]["forecast"],
    "account_forecast_usd": budgets["AdaptiveRhoPlatform-Monthly-20USD"]["forecast"],
    "already_pending_stage_a_and_small_b_reservation_usd_conservatively_held": str(D(already_pending) / USD),
    "max_mean_non_compute_micro_usd_per_workflow_under_100_before_remaining_costs":
        unallocated_before_deploy_and_retry_costs // len(grid),
    "s6_only_sample_based_extrapolation_fargate_ipv4_usd": str(repeat_projection),
    "sequential_minutes_assumption": minutes,
    "compute_and_ipv4_scenario_usd": str(compute_ip),
    "compute_and_ipv4_if_relaunching_every_phase_scenario_usd": str(without_worker_reuse),
    "sfn_scenario_usd_200_transitions_per_row": str(state_transitions),
    "lambda_five_second_per_minute_invocation_scenario_usd": str(lambda_5_seconds.quantize(D(".000001"))),
    "lambda_at_declared_timeouts_upper_scenario_usd": str(lambda_timeout_ceiling.quantize(D(".000001"))),
    "dynamodb_scan_sensitivity": scan_scenarios,
    "one_scan_per_minute_at_1_kib_new_item_scenario_usd": str(one_scan_1k.quantize(D(".000001"))),
    "missing_service_usage": metrics["perMinute"],
    "scenario_exclusions": ["coordinator Lambda, DynamoDB writes and AWS charges outside the model",
                            "CloudWatch logs, S3, ECR, SQS, deploy and retry allowances",
                            "migration between months and worker restarts or extra workflow transitions"],
    "assumptions": ["S7 and S8 can reuse lanes across phases; this topology is not deployed",
                    "45,000 microUSD is the current per-run envelope overhead, not a forecasted invoice",
                    "scan scenario uses three consistent scans per minute and linear item growth within each block"],
}
assert reserved + blocks[0]["internal_reserve_micro_usd"] > RUNTIME_MONTHLY_MAXIMUM
assert additional > 100_000_000
(root / "protocol/full-series-budget-audit.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
with (root / "protocol/full-series-budget-envelope.csv").open("w", encoding="utf-8", newline="") as f:
    writer = csv.DictWriter(f, fieldnames=blocks[0].keys())
    writer.writeheader()
    writer.writerows(blocks)
print(json.dumps({key: report[key] for key in ("status", "s6_alone_required_cap_micro_usd",
                   "full_additional_reservation_micro_usd_at_current_overhead",
                   "full_required_cap_micro_usd_at_current_overhead", "compute_and_ipv4_scenario_usd",
                   "dynamodb_scan_sensitivity")}))
