"""Package the locally built Chapter 4 worker, watchdog and two Lambda handlers."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
from shutil import copy2
import subprocess
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


HERE=Path(__file__).resolve().parent
WORKER_BASE="sha256:5fa308a7771806e181a5fd69a0b33c9b8dc1b97b1b93c954ee92e04049b01501"
WATCHDOG_BASE="sha256:5c9944a0c7aaed52e19baec96dcd93bd06e2858d4330c5b1800f32db75003bec"
MODEL_SHA="70e4b7f2b9cb04f7332cc4d3cbc08a0c4ce7b10f9d0ffe2a54e64b649d081d65"


def run(*args):
    result=subprocess.run(args,capture_output=True,text=True)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return result.stdout.strip()


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def bundle(compiler, entry, output):
    run("node",str(compiler),str(entry),"--bundle","--minify","--target=node22","--format=cjs","--platform=node",
        "--legal-comments=none",f"--outfile={output}")


def image(label, base, stage):
    pinned=json.loads(run("docker","image","inspect",base))[0]
    if pinned["Id"] != base or pinned["Architecture"]!="amd64" or pinned["Os"]!="linux":
        raise ValueError(f"Unexpected local {label} base image identity")
    base_tag=f"adaptive-rho-ch4-{label}:local-base-{base[7:19]}"
    tag=f"adaptive-rho-ch4-{label}:s8-candidate-20261208"
    run("docker","tag",base,base_tag)
    target=(stage/"Dockerfile")
    copies= "COPY --chown=65532:65532 host.cjs /app/host.cjs\n" if label=="watchdog" else (
        "COPY --chown=65532:65532 worker.cjs runtime.json /app/\n"
        "COPY --chown=65532:65532 chapter4_package_worker.py medium_package_probe.py chapter4-model.onnx /app/calibration/\n")
    target.write_text(f"FROM {base_tag}\n"+copies,encoding="utf-8")
    run("docker","build","--pull=false","--network=none","--platform","linux/amd64","--provenance=false",
        "--sbom=false","--tag",tag,str(stage))
    observed=json.loads(run("docker","image","inspect",tag))[0]
    assert observed["Architecture"]=="amd64" and observed["Os"]=="linux"
    return {"tag":tag,"digest":observed["Id"],"base":base}


def main(repo, infra, package, target):
    target.mkdir(parents=True,exist_ok=True)
    compiler=repo/"infra/node_modules/esbuild/bin/esbuild"
    watchdog=(package.parent/"stage-a-stop-control-witness-20261208/watchdog-image-digest.txt").read_text().strip()
    assert watchdog==WATCHDOG_BASE
    inv={}
    for name,symbol in (("coordinator","CoordinatorAD296816"),("reconciler","Reconciler066B3B2B")):
        source=target/(name+".js")
        bundle(compiler,infra/"lambda"/f"execution-{name}-handler.ts",source)
        dest=target/(name+".zip")
        entry=ZipInfo("index.js",(2026,12,8,0,0,0))
        entry.compress_type=ZIP_DEFLATED
        entry.external_attr=0o100644<<16
        with ZipFile(dest,"w",compression=ZIP_DEFLATED) as archive:
            archive.writestr(entry,source.read_bytes())
        with ZipFile(dest) as archive:
            assert archive.testzip() is None and archive.read("index.js")==source.read_bytes()
        inv[name]={"file":dest.name,"logical_id":symbol,"sha256":"sha256:"+digest(dest),
                   "handler_sha256":"sha256:"+digest(source)}
    stage=target/"worker"
    stage.mkdir(exist_ok=True)
    bundle(compiler,infra/"lib/cloud-worker-main.ts",stage/"worker.cjs")
    runtime=json.loads((package.parent/"ecs-phased-runtime-qualification/image/runtime.json").read_bytes())
    runtime["chapter4_package"]="chapter4-cloud-package-input.1"
    (stage/"runtime.json").write_text(json.dumps(runtime,separators=(",",":"))+"\n",encoding="utf-8")
    copy2(package/"chapter4_package_worker.py",stage)
    copy2(HERE/"medium_package_probe.py",stage)
    model=repo/"artifacts/research-to-report/20261207-chapter4-local-v1/chapter4-model-main/accepted-model.onnx"
    assert digest(model)==MODEL_SHA
    copy2(model,stage/"chapter4-model.onnx")
    inv["worker"]=image("worker",WORKER_BASE,stage)
    stage=target/"watchdog"
    stage.mkdir(exist_ok=True)
    bundle(compiler,infra/"lib/medium-calibration-watchdog-entry.ts",stage/"host.cjs")
    inv["watchdog"]=image("watchdog",watchdog,stage)
    (target/"artifacts.json").write_text(json.dumps(inv,indent=2)+"\n",encoding="utf-8")
    print(json.dumps(inv,indent=2))


if __name__=="__main__":
    parser=ArgumentParser(description=__doc__)
    for name in ("repo","infra","package","target"):
        parser.add_argument(name,type=Path)
    arguments=parser.parse_args()
    main(*(getattr(arguments,name).resolve() for name in ("repo","infra","package","target")))
