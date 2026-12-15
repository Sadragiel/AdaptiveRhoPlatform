"""Exercise the producer's exact hash against the TypeScript consumer's launch gate."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess

import broker


def main(repo, incident):
    here = Path(__file__).resolve().parent
    scope = json.loads((here/"study-scope.json").read_bytes())
    record = json.loads(incident.read_bytes())["admission"][0]
    wire = record["admission"]["M"]

    def fields(document):
        result = {}
        for name, value in document.items():
            key, raw = next(iter(value.items()))
            result[name] = int(raw) if key == "N" else raw
        return result

    incident_env, incident_rates = fields(wire["envelope"]["M"]), fields(wire["rates"]["M"])
    now = incident_rates["validUntilEpochSeconds"] - 2400
    rejected = record["envelope_hash"]["S"]
    live = broker.envelope(scope["runs"][scope["recovery_ids"][0]],scope["recovery_image"],now)
    assert live[:2] == (incident_env,incident_rates) and live[2] != rejected
    cases = []
    groups = {(row["workers"],row["deadline_seconds"]):row for row in scope["runs"].values()
              if row["kind"] not in ("S8", "S8Q")}
    for row in groups.values():
        for timestamp in (now,now+1,now+3600):
            envelope, rates, digest = broker.envelope(row,scope["recovery_image"],timestamp)
            cases.append({"envelope":envelope,"rates":rates,"now":timestamp,"hash":digest,"reserved":row["reserve_micro_usd"]})
    request = {"cases":cases,"incident":{"envelope":incident_env,"rates":incident_rates,"now":now,
                "rejected":rejected,"expected":live[2],"reserved":scope["runs"][scope["recovery_ids"][0]]["reserve_micro_usd"]}}
    js = """
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { estimateEnvelope, mayLaunch } = require(process.argv[1]);
const data = JSON.parse(fs.readFileSync(0,'utf8'));
for (const c of data.cases) {
  const result = estimateEnvelope(c.envelope,c.rates,c.now);
  assert.equal(result.envelopeHash,c.hash);
  assert.equal(result.reservedMicroUsd,c.reserved);
  assert.equal(mayLaunch(c.envelope,c.rates,{totalStarts:0,runningTasks:0,reservedMicroUsd:c.reserved,
    cancelled:false,deadlineEpochSeconds:c.now+900},c.now),true);
}
const c = data.incident;
const estimated = estimateEnvelope(c.envelope,c.rates,c.now);
assert.notEqual(estimated.envelopeHash,c.rejected);
assert.equal(estimated.envelopeHash,c.expected);
assert.equal(estimated.reservedMicroUsd,c.reserved);
assert.notEqual(estimated.envelopeHash,estimateEnvelope(c.envelope,
  {...c.rates,validUntilEpochSeconds:c.rates.validUntilEpochSeconds+1},c.now).envelopeHash);
process.stdout.write(JSON.stringify({compatibility_cases:data.cases.length,reproduced_production_rejection:true,
  stored_hash:c.rejected, runtime_expected_hash:c.expected, reserve_micro_usd:c.reserved}));
"""
    result = subprocess.run(["node","--experimental-strip-types","-e",js,str(repo/"infra/lib/execution-envelope.ts")],
                            input=json.dumps(request),text=True,capture_output=True,check=True)
    print(json.dumps({"at":datetime.now(timezone.utc).isoformat(),**json.loads(result.stdout)},indent=2))


if __name__ == "__main__":
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("repo",type=Path)
    options.add_argument("incident",type=Path)
    args=options.parse_args()
    main(args.repo.resolve(),args.incident)
