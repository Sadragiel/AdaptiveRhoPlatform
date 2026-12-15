"""Replay the new S8 lane entry point in the qualified Linux image without AWS."""
from argparse import ArgumentParser
from collections import Counter
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import subprocess


IMAGE = "sha256:5fa308a7771806e181a5fd69a0b33c9b8dc1b97b1b93c954ee92e04049b01501"
MODEL = "70e4b7f2b9cb04f7332cc4d3cbc08a0c4ce7b10f9d0ffe2a54e64b649d081d65"
HERE = Path(__file__).resolve().parent


def main(repo, stage, scopefile):
    image = json.loads(subprocess.check_output(["docker","image","inspect",IMAGE]))[0]
    assert image["Architecture"]=="amd64" and image["Os"]=="linux" and image["Id"]==IMAGE
    assert any(ref.endswith("@"+IMAGE) for ref in image["RepoDigests"])
    model=repo/"artifacts/research-to-report/20261207-chapter4-local-v1/chapter4-model-main/accepted-model.onnx"
    assert sha256(model.read_bytes()).hexdigest()==MODEL
    scope=json.loads(scopefile.read_bytes())
    driver="""import runpy,sys,time
path='/probe/chapter4_package_worker.py'
sys.argv=[path]+sys.argv[1:-1]+[str(time.time_ns()//1000000+int(sys.argv[-1]))]
runpy.run_path(path,run_name='__main__')
"""
    results=[]
    for id in scope["package_qualification_ids"]:
        row=scope["runs"][id]
        if row.get("stop_control") or row["input"]["condition"]!=0:
            continue
        payload=row["input"]|{"documents":scope["condition_documents"]["0"]}
        raw=(json.dumps(payload,sort_keys=True,separators=(",",":"),ensure_ascii=False)+"\n").encode()
        assert "sha256:"+sha256(raw).hexdigest()==row["configuration_sha256"]
        for phase,lane,duration in ((0,0,2500),(1,1,-200)):
            assigned=1 if payload["worker_treatment"] in ("adaptive_dp","full") and phase!=1 else 2
            off,count=((0,16),(16,32),(48,16))[phase]
            expected=[doc["context_id"] for doc in payload["documents"][off+lane:off+count:assigned]]
            ran=subprocess.run(["docker","run","--rm","-i","--pull","never","--network","none","--read-only",
                "--cap-drop","ALL","--security-opt","no-new-privileges","--cpus","1","--memory","1536m",
                "--tmpfs","/tmp:rw,noexec,nosuid,mode=1777,size=64m",
                "--mount",f"type=bind,source={stage / 'chapter4_package_worker.py'},target=/probe/chapter4_package_worker.py,readonly",
                "--mount",f"type=bind,source={HERE / 'medium_package_probe.py'},target=/probe/medium_package_probe.py,readonly",
                "--mount",f"type=bind,source={model},target=/app/calibration/chapter4-model.onnx,readonly",
                "-e","PYTHONPATH=/probe:/app/calibration:/app/python","-e","PYTHONDONTWRITEBYTECODE=1","-e","OPENBLAS_NUM_THREADS=1",
                "--entrypoint","/usr/local/bin/python",IMAGE,"-c",driver,id,row["configuration_sha256"],str(phase),str(lane),str(duration)],
                input=raw,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=45,check=True)
            data=json.loads(ran.stdout)
            assert data["schema_version"]=="chapter4-cloud-package-shard.1" and data["model_sha256"]=="sha256:"+MODEL
            assert data["experiment_id"]==id and data["configuration_hash"]==row["configuration_sha256"]
            assert data["phase"]==phase and data["lane"]==lane and [task["context_id"] for task in data["tasks"]]==expected
            if duration<0:
                assert all(task["status"]=="timeout" and task["transitions"]==0 for task in data["tasks"])
            results.append({"experiment":id,"configuration":payload["worker_treatment"],"phase":phase,"lane":lane,
                "task_records":len(data["tasks"]),"states":Counter(task["status"] for task in data["tasks"]),
                "sha256":"sha256:"+sha256(ran.stdout).hexdigest()})
    assert len(results)==12
    print(json.dumps({"at":datetime.now(timezone.utc).isoformat(),"image":IMAGE,"model":"sha256:"+MODEL,
        "network":"disabled","adopted_worker_image":True,"cases":results},indent=2))


if __name__=="__main__":
    parser=ArgumentParser(description=__doc__)
    for name in ("repo","stage","scope"):
        parser.add_argument(name,type=Path)
    options=parser.parse_args()
    main(options.repo.resolve(),options.stage.resolve(),options.scope.resolve())
