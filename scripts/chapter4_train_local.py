"""Grow the existing Deep Sets scorer with bounded, whole-group minibatches."""
from __future__ import annotations

import argparse
import csv
import io
import json
import math
import os
import time
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from scipy.stats import spearmanr
import torch
from torch.nn import functional as F

from adaptive_rho.neural.scorer import CONTEXT_FEATURE_NAMES, STEP_FEATURE_NAMES, DeepSetCandidateScorer
from adaptive_rho.selection_rules import CURRENT_SELECTION_RULE, validation_selection_key
from adaptive_rho.spectral.pipeline import atomic_write, canonical_bytes, file_sha256
from chapter4_exact_labels import COUNTS, LABEL_VERSION, RS, split_for

SETTINGS = {"seeds": [20261207081, 20261207082, 20261207083], "group_batch": 64,
            "max_epochs": 8, "patience": 3, "hidden_size": 16, "learning_rate": .002,
            "weight_decay": .0001, "ranking_weight": .15, "ranking_temperature": .05,
            "top_k": 4, "onnx_tolerance": 1e-5, "selection": CURRENT_SELECTION_RULE}


def load_split(root, evidence, split):
    parts = [part for part in evidence["parts"] if part["split"] == split]
    items = {k: [] for k in ("steps", "features", "labels", "contexts", "indices", "ids")}
    for part in parts:
        p = root / part["name"]
        if file_sha256(p) != part["sha256"]:
            raise ValueError("Packed dataset digest mismatch")
        with np.load(p, allow_pickle=False) as rows:
            if list(rows["indices"]) != part["indices"] or any(split_for(i) != split for i in part["indices"]):
                raise ValueError("Mixed split in packed data")
            for k in items:
                items[k].append(rows[k])
    joined = {k: np.concatenate(v) for k, v in items.items()}
    expected = evidence["counts"][split]
    if (len(joined["indices"]) != expected or len(set(joined["indices"])) != expected or
            len(set(joined["contexts"])) != expected or joined["labels"].shape != (expected, 3, 32) or
            joined["steps"].shape != (expected, 3, 32, 32, 4) or joined["features"].shape != (expected, 3, 32, 8) or
            joined["ids"].shape != (expected, 3, 32)):
        raise ValueError("Packed dataset dimensions mismatch")
    for key in ("steps", "labels", "features"):
        if not np.isfinite(joined[key]).all():
            raise ValueError(f"Nonfinite tensor {key}")
    joined["target"] = torch.from_numpy(joined["labels"].reshape(-1,32).astype(np.float32))
    joined["steps"] = torch.from_numpy(joined["steps"].reshape(-1,32,32,4))
    joined["features"] = torch.from_numpy(joined["features"].reshape(-1,32,8))
    joined["mask"] = torch.arange(32)[None,:] < torch.tensor(RS).repeat(expected)[:,None]
    return joined


def model_for(train):
    active = train["steps"][train["mask"][:, None, :].expand(-1,32,-1)]
    context = train["features"].reshape(-1,8)
    return DeepSetCandidateScorer(active.mean(0), active.std(0).clamp_min(1e-6),
                                  context.mean(0), context.std(0).clamp_min(1e-6), SETTINGS["hidden_size"])


def batch(data, selection):
    steps = data["steps"][selection].reshape(-1,32,4)
    mask = data["mask"][selection].repeat_interleave(32,dim=0).to(torch.float32)
    features = data["features"][selection].reshape(-1,8)
    return steps, mask, features


def ranking(pred, target, above):
    delta = target[:,:,None]-target[:,None,:]
    comparable = (delta.abs()>1e-8) & above
    differences = pred[:,:,None]-pred[:,None,:]
    count = comparable.sum((1,2))
    per_pair = F.softplus(-delta.sign()*differences/SETTINGS["ranking_temperature"])*comparable
    eligible = count > 0
    return (per_pair.sum((1,2))[eligible]/count[eligible]).mean() if eligible.any() else pred.sum()*0


def metrics(target, pred):
    if pred.shape != target.shape or len(target.shape)!=2 or target.shape[1]!=32 or not np.isfinite(pred).all():
        raise ValueError("Invalid grouped predictions")
    best = np.argmax(target,axis=1)
    ordered = np.argsort(-pred,axis=1,kind="stable")
    top = ordered[:,0]
    index = np.arange(len(target))
    errors = pred.astype(np.float64)-target
    corr = spearmanr(target.ravel(), pred.ravel()).statistic if np.ptp(target)>0 and np.ptp(pred)>0 else math.nan
    matches = int(np.sum(top==best))
    recovered = int(np.sum(np.any(ordered[:,:4]==best[:,None],axis=1)))
    return {"rows":target.size,"groups":len(target),"mae":float(np.mean(np.abs(errors))),
            "rmse":float(np.sqrt(np.mean(errors**2))),"spearman":None if not np.isfinite(corr) else float(corr),
            "top1_matches":matches,"top1_percent":100*matches/len(target),
            "top4_matches":recovered,"top4_percent":100*recovered/len(target),
            "mean_regret":float(np.mean(target[index,best]-target[index,top]))}


def scoring(model, data, session=None):
    model.eval()
    outputs, other = [], []
    with torch.inference_mode():
        for start in range(0,len(data["target"]),64):
            tensors = batch(data,slice(start,start+64))
            pt = model(*tensors).reshape(-1,32).numpy()
            outputs.append(pt)
            if session is not None:
                other.append(session.run(["score"],{k:t.numpy() for k,t in zip(("steps","mask","context"),tensors,strict=True)})[0].reshape(-1,32))
    return np.concatenate(outputs), np.concatenate(other) if other else None


def save_torch(path, obj):
    mem=io.BytesIO()
    torch.save(obj,mem)
    atomic_write(path,mem.getvalue())


def train_seed(train,val,output,seed,binding,initial):
    torch.manual_seed(seed)
    model=DeepSetCandidateScorer(*initial,SETTINGS["hidden_size"])
    opt=torch.optim.AdamW(model.parameters(),lr=SETTINGS["learning_rate"],weight_decay=SETTINGS["weight_decay"])
    g=torch.Generator().manual_seed(seed)
    state_file=output/f"seed-{seed}.resume.pt"
    completed=output/f"seed-{seed}.json"
    if completed.exists():
        proof=json.loads(completed.read_bytes())
        if proof["binding"] != binding or proof["seed"] != seed or file_sha256(state_file)!=proof["state_sha256"]:
            raise ValueError("Seed receipt digest mismatch")
        return proof
    start,wait, history,best,best_metrics,best_epoch=0,0,[],None,None,0
    if state_file.exists():
        state=torch.load(state_file,weights_only=True,map_location="cpu")
        if state["binding"]!=binding or state["seed"]!=seed:
            raise ValueError("Foreign training checkpoint")
        model.load_state_dict(state["model"])
        opt.load_state_dict(state["optimizer"])
        g.set_state(state["generator"])
        start,wait,history,best,best_metrics,best_epoch=(state[key] for key in ("epoch","wait","history","best","metrics","best_epoch"))
    above=torch.triu(torch.ones((32,32),dtype=torch.bool),diagonal=1)
    target_val=val["labels"].reshape(-1,32)
    started=time.perf_counter()
    for epoch in range(start,SETTINGS["max_epochs"]):
        if wait>=SETTINGS["patience"]:
            break
        epoch_started=time.perf_counter()
        model.train()
        mean=0.0
        for select in torch.randperm(len(train["target"]),generator=g).split(SETTINGS["group_batch"]):
            opt.zero_grad(set_to_none=True)
            scores=model(*batch(train,select)).reshape(-1,32)
            labels=train["target"][select]
            loss=F.mse_loss(scores,labels)+SETTINGS["ranking_weight"]*ranking(scores,labels,above)
            if not torch.isfinite(loss):
                raise ValueError("Nonfinite optimizer loss")
            loss.backward()
            opt.step()
            mean+=float(loss.detach())*len(select)
        validation,_=scoring(model,val)
        observed=metrics(target_val,validation)
        if best_metrics is None or validation_selection_key(observed)<validation_selection_key(best_metrics):
            best={k:v.detach().clone() for k,v in model.state_dict().items()}
            best_metrics,best_epoch,wait=observed,epoch+1,0
        else:
            wait+=1
        history.append({"epoch":epoch+1,"loss":mean/len(train["target"]),"validation":observed,
                        "seconds":time.perf_counter()-epoch_started})
        save_torch(state_file,{"binding":binding,"seed":seed,"epoch":epoch+1,"wait":wait,"history":history,
                              "best":best,"metrics":best_metrics,"best_epoch":best_epoch,
                              "model":model.state_dict(),"optimizer":opt.state_dict(),"generator":g.get_state()})
        print(f"seed {seed} epoch {epoch+1} validation RMSE {observed['rmse']:.6f}",flush=True)
    proof={"binding":binding,"seed":seed,"best_epoch":best_epoch,"validation":best_metrics,"history":history,
           "state_sha256":file_sha256(state_file),"duration_seconds":time.perf_counter()-started}
    atomic_write(completed,canonical_bytes(proof))
    return proof


def write_csv(path, rows):
    stream=io.StringIO(newline="")
    writer=csv.DictWriter(stream,fieldnames=tuple(rows[0]))
    writer.writeheader()
    writer.writerows(rows)
    atomic_write(path,stream.getvalue().encode())


def run(source, output, role):
    digest=file_sha256(source/"manifest.json")
    evidence=json.loads((source/"manifest.json").read_bytes())
    if (evidence["binding"]["role"]!=role or evidence["binding"]["schema"]!=LABEL_VERSION or
            not evidence["complete"] or evidence["counts"]!=COUNTS[role] or evidence["candidates"]!=96*sum(COUNTS[role].values())):
        raise ValueError("Exact labels fail acceptance")
    binding={"role":role,"exact_labels_manifest_sha256":digest,"settings":SETTINGS,
             "runner_sha256":file_sha256(Path(__file__)),"torch":str(torch.__version__)}
    output.mkdir(parents=True,exist_ok=True)
    intent=output/"intent.json"
    if intent.exists() and intent.read_bytes()!=canonical_bytes(binding):
        raise ValueError("Model intent changed")
    if not intent.exists():
        atomic_write(intent,canonical_bytes(binding))
    torch.use_deterministic_algorithms(True)
    train,val=(load_split(source,evidence,split) for split in ("train","validation"))
    if set(train["contexts"])&set(val["contexts"]):
        raise ValueError("Training and validation overlap")
    initial_model=model_for(train)
    initial=(initial_model.step_mean,initial_model.step_scale,initial_model.context_mean,initial_model.context_scale)
    receipts=[train_seed(train,val,output,seed,binding,initial) for seed in SETTINGS["seeds"]]
    accepted=min(receipts,key=lambda row:validation_selection_key(row["validation"]))
    frozen_path=output/"accepted-model.json"
    state_file=output/f"seed-{accepted['seed']}.resume.pt"
    if file_sha256(state_file)!=accepted["state_sha256"]:
        raise ValueError("Accepted training checkpoint changed")
    state=torch.load(state_file,weights_only=True,map_location="cpu")
    model=DeepSetCandidateScorer(*initial,SETTINGS["hidden_size"])
    model.load_state_dict(state["best"])
    model.eval()
    weight_path=output/"accepted-model.pt"
    model_path=output/"accepted-model.onnx"
    if not frozen_path.exists():
        temp=output/"accepted.tmp.onnx"
        args=batch(val,slice(0,3))
        torch.onnx.export(model,args,temp,input_names=["steps","mask","context"],output_names=["score"],
                          dynamic_axes={"steps":{0:"batch"},"mask":{0:"batch"},"context":{0:"batch"},"score":{0:"batch"}},
                          opset_version=18,dynamo=False)
        onnx.checker.check_model(str(temp))
        os.replace(temp,model_path)
        save_torch(weight_path,{"state_dict":state["best"],"binding":binding,"seed":accepted["seed"]})
        atomic_write(frozen_path,canonical_bytes({"binding":binding,"accepted_seed":accepted["seed"],"validation":accepted["validation"],
                                                 "checkpoint_sha256":accepted["state_sha256"],"onnx_sha256":file_sha256(model_path),
                                                 "weights_sha256":file_sha256(weight_path)}))
    frozen=json.loads(frozen_path.read_bytes())
    if (frozen["binding"]!=binding or frozen["accepted_seed"]!=accepted["seed"] or frozen["checkpoint_sha256"]!=accepted["state_sha256"] or
            frozen["onnx_sha256"]!=file_sha256(model_path) or frozen["weights_sha256"]!=file_sha256(weight_path)):
        raise ValueError("Accepted model no longer matches the frozen receipt")

    # The TEST features and labels are first opened after the accepted weights, ONNX and selection are immutable.
    test=load_split(source,evidence,"test")
    if set(test["contexts"])&(set(train["contexts"])|set(val["contexts"])):
        raise ValueError("Holdout split leakage")
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=2
    opts.inter_op_num_threads=1
    session=ort.InferenceSession(str(model_path),sess_options=opts,providers=["CPUExecutionProvider"])
    pt,pred=scoring(model,test,session)
    if not np.isfinite(pred).all() or np.max(np.abs(pt-pred))>SETTINGS["onnx_tolerance"]:
        raise ValueError("Full TEST ONNX/PyTorch parity exceeded tolerance")
    truth=test["labels"]
    pred=pred.reshape(truth.shape)
    raw=[]
    for i,context in enumerate(test["contexts"]):
        for g,r in enumerate(RS):
            for ordinal in range(32):
                raw.append({"context_id":context,"r":r,"ordinal":ordinal,"candidate_id":test["ids"][i,g,ordinal],
                            "exact_gap":truth[i,g,ordinal],"prediction":float(pred[i,g,ordinal])})
    summary=[{"r":r,**metrics(truth[:,i,:],pred[:,i,:])} for i,r in enumerate(RS)]
    summary.append({"r":"Разом",**metrics(truth.reshape(-1,32),pred.reshape(-1,32))})
    write_csv(output/"test-predictions.csv",raw)
    write_csv(output/"table-4.3.csv",summary)
    lines=[r"\begin{tabular}{lrrrrrr}",r"\hline",
           r"$r$ & MAE & RMSE & Спірмен & Точний вибір, \% & Еталон у четвірці, \% & Втрата вибору \\",r"\hline"]
    for row in summary:
        fields=[row[k] for k in ("mae","rmse","spearman","top1_percent","top4_percent","mean_regret")]
        cells=["—" if v is None else f"{v:.{p}f}".replace(".",",") for v,p in zip(fields,(6,6,4,2,2,6),strict=True)]
        lines.append(" & ".join([str(row["r"]),*cells])+r" \\")
    lines.extend([r"\hline",r"\end{tabular}"])
    atomic_write(output/"table-4.3.tex",("\n".join(lines)+"\n").encode())
    proof={"role":role,"binding":binding,"frozen_sha256":file_sha256(frozen_path),
           "counts":{"test_contexts":len(test["contexts"]),"test_groups":len(test["target"]),"test_candidates":truth.size},
           "onnx_max_error":float(np.max(np.abs(pt-pred.reshape(-1,32)))),"summary":summary,
           "outputs":{p:file_sha256(output/p) for p in ("test-predictions.csv","table-4.3.csv","table-4.3.tex")}}
    atomic_write(output/"result.json",canonical_bytes(proof))
    print(json.dumps({"role":role,"counts":proof["counts"],"seed":accepted["seed"],"onnx_max_error":proof["onnx_max_error"],
                      "result_sha256":file_sha256(output/"result.json")}),flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role",choices=COUNTS)
    parser.add_argument("source",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--threads",type=int,default=3)
    args=parser.parse_args()
    if not 1<=args.threads<=8:
        raise ValueError("Unbounded Torch thread count")
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    run(args.source,args.output,args.role)
