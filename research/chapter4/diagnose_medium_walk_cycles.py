"""Trace deterministic two-cycles in the pre-study arithmetic qualification."""
from collections import Counter
import json
from pathlib import Path
import random
import sys

root = Path(__file__).resolve().parent
repo = Path(sys.argv[1])
sys.path[:0] = [str(repo / "scripts"), str(repo / "python")]
import chapter4_local_workload as workload
from adaptive_rho.spectral.pipeline import derive_seed
from verify_chapter4_local_series import reference_mul, reference_sum

candidate = root / "protocol/medium-inputs/condition-02.json"
documents = json.loads(candidate.read_bytes())["documents"]
probe = json.loads((root / "local/medium-package-qualification/short-deadline-64-task-probe.json").read_bytes())
seed = int(probe["paired_seed"])
arithmetic = next(row for row in probe["configurations"] if row["configuration"] == "arithmetic_walk")
assert arithmetic["counts"] == {"uninformative": 64}
def guarded_transition(context, table):
    """An exploratory stateless alternative that excludes the negation two-cycle."""
    p, q = context.p, context.q
    size = len(table)

    def choose(point):
        tag = workload.tag(point, size)
        for shift in range(size):
            j = (tag + shift) % size
            raw = workload.projective_add(point, table[j][0], p, context.a)
            if raw is None or 2 * raw[1] <= p or workload.tag((raw[0], p - raw[1]), size) != j:
                return j, raw
        return None, workload.projective_add(point, point, p, context.a)

    def advance(state):
        point, a, b, _ = state
        index, raw = choose(point)
        if index is None:
            coefficients = 2 * a % q, 2 * b % q
        else:
            coefficients = (a + table[index][1]) % q, (b + table[index][2]) % q
        return workload.canonicalize((raw, *coefficients, index), p, q)
    return advance


def observed_cycles(advance, start, context, target):
    seen = {}
    state = start
    for step in range(65):
        point, alpha, beta = state[:3]
        if point in seen:
            earlier, indexed_alpha, indexed_beta = seen[point]
            if (alpha, beta) == (indexed_alpha, indexed_beta):
                equation = reference_sum(reference_mul(context.generator, alpha, context.p, context.a),
                                         reference_mul(target, beta, context.p, context.a), context.p, context.a)
                assert point == equation
                return step - earlier
            break
        seen[point] = step, alpha, beta
        state = advance(state)
    return None


readbacks = []
for doc in documents:
    context, target = workload.context(doc)
    table, ordinal, _ = workload.build_selection(context, target, doc, "arithmetic_walk", False)
    advance = workload.walk_advance(context, table, True)
    rng = random.Random(derive_seed(workload.ROOT, context.context_id, seed, "paired-search"))
    guarded = guarded_transition(context, table)
    cycle_lengths, guarded_cycle_lengths = [], []
    for _ in range(workload.RESTARTS):
        state = workload.canonicalize(workload.make_start(context, target, rng), context.p, context.q)
        base_cycle = observed_cycles(advance, state, context, target)
        guarded_cycle = observed_cycles(guarded, state, context, target)
        if base_cycle:
            cycle_lengths.append(base_cycle)
        if guarded_cycle:
            guarded_cycle_lengths.append(guarded_cycle)
        endpoint, a, b, _ = guarded(state)
        assert endpoint == reference_sum(reference_mul(context.generator, a, context.p, context.a),
                                         reference_mul(target, b, context.p, context.a), context.p, context.a)
    readbacks.append({"context_id": doc["context_id"], "candidate": ordinal, "fruitless_cycle_lengths": cycle_lengths,
                      "exploratory_guarded_cycle_lengths": guarded_cycle_lengths})
assert len(readbacks) == 64
counts = Counter(length for row in readbacks for length in row["fruitless_cycle_lengths"])
out = {"scope": "local qualification, up to 64 transitions per fresh start", "configuration": "arithmetic_walk",
       "context_count": len(readbacks), "contexts_with_two_cycle": sum(2 in row["fruitless_cycle_lengths"] for row in readbacks),
       "cycle_length_counts": counts,
       "exploratory_contexts_with_two_cycle": sum(2 in row["exploratory_guarded_cycle_lengths"] for row in readbacks),
       "exploratory_alternative_is_outside_frozen_main_treatment": True,
       "traces": readbacks}
folder = root / "local/medium-package-qualification"
(folder / "arithmetic-cycle-diagnostic.json").write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
print(json.dumps({key: value for key, value in out.items() if key != "traces"}))
