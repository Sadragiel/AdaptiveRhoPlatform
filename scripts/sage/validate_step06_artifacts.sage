import json
import sys
from pathlib import Path
from sage.all import EllipticCurve, GF, Integer

root = Path(sys.argv[1])
contexts = 0
candidates = 0
for context_path in sorted((root / "contexts").glob("*.json")):
    context = json.loads(context_path.read_text(encoding="utf-8"))
    p = Integer(context["modulus"])
    E = EllipticCurve(GF(p), [Integer(context["a"]), Integer(context["b"])])
    assert E.order() == Integer(context["full_curve_order"])
    q = Integer(context["subgroup_order"])
    P = E(Integer(context["generator"]["x"]), Integer(context["generator"]["y"]))
    Q = E(Integer(context["target"]["x"]), Integer(context["target"]["y"]))
    k = Integer(context["validation_scalar"])
    assert q.is_prime() and q * P == E(0) and Q == k * P
    candidate_path = root / "candidates" / (context_path.stem + ".jsonl")
    for line in candidate_path.read_text(encoding="utf-8").splitlines():
        if not line:
            continue
        candidate = json.loads(line)
        assert candidate["context_id"] == context["context_id"]
        assert candidate["split"] == context["split"]
        assert len(candidate["steps"]) == candidate["r"]
        seen = set()
        for step in candidate["steps"]:
            alpha, beta = Integer(step["alpha"]), Integer(step["beta"])
            M = E(Integer(step["x"]), Integer(step["y"]))
            assert (alpha, beta) != (0, 0)
            assert M == alpha * P + beta * Q and q * M == E(0)
            assert M not in seen
            seen.add(M)
        candidates += 1
    contexts += 1
print(json.dumps({"contexts": int(contexts), "candidates": int(candidates)}, sort_keys=True))
