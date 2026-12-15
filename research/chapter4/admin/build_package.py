"""Assemble and verify a deterministic operator archive. No network or AWS access."""
from collections import Counter, defaultdict
from hashlib import sha256
from pathlib import Path
import json
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from make_template import HERE


def digest(data):
    return sha256(data).hexdigest()


def zip_bytes(path, files):
    with ZipFile(path, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name, raw in sorted(files.items()):
            entry = ZipInfo(name, (2026,12,8,0,0,0))
            entry.external_attr = 0o100644 << 16
            entry.compress_type = ZIP_DEFLATED
            archive.writestr(entry,raw)
    with ZipFile(path) as checked:
        if checked.testzip() is not None or checked.namelist() != sorted(files):
            raise RuntimeError("ZIP integrity or inventory differs")
        for name, raw in files.items():
            if checked.read(name) != raw:
                raise RuntimeError(f"Archived bytes changed: {name}")


def main(destination):
    code = ("broker.py","study-scope.json")
    zip_bytes(HERE/"admission.zip",{name:(HERE/name).read_bytes() for name in code})
    names = ("README.md","admission-template.json","admission.zip","assemble_scope.py","broker.py","build_package.py",
             "install_admin.py","make_template.py","run_study.py","study-scope.json","test_package.py")
    files = {name:(HERE/name).read_bytes() for name in names}
    inventory = {name:digest(raw) for name,raw in files.items()}
    manifest = (json.dumps(inventory,sort_keys=True,indent=2)+"\n").encode()
    (HERE/"inventory.json").write_bytes(manifest)
    zip_bytes(destination,{f"ch4-research-one-time-admin-v2/{name}":raw for name,raw in files.items() | {"inventory.json":manifest}.items()})
    scope = json.loads(files["study-scope.json"])
    by_kind = Counter()
    by_ledger = defaultdict(int)
    for run in scope["runs"].values():
        by_kind[run["kind"]] += run["hold_micro_usd"]
        by_ledger[run["kind"]] += run["reserve_micro_usd"]
    print(json.dumps({"archive":str(destination),"sha256":digest(destination.read_bytes()),
          "file_count":len(files)+1,"archive_bytes":destination.stat().st_size,"admission_sha256":inventory["admission.zip"],
          "scope_sha256":inventory["study-scope.json"],"planned_holds_micro_usd":by_kind,"ledger_micro_usd":by_ledger,
          "plan_total_with_carry_micro_usd":sum(by_kind.values())+scope["initial_cost_hold_micro_usd"],
          "qualification_with_carry_micro_usd":by_kind["S7Q"]+by_kind["S8Q"]+scope["initial_qualification_hold_micro_usd"]}))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
