"""Raw tensor checkpoint binding without unpickling; fixed smoke serialization.

data.pkl is compared as inert bytes only. Numerical tensors are reconstructed
into the audited ONNX graph, never interpreted by torch.load or pickle.
"""
import io
import math
import zipfile
import numpy as np
import onnx
from adaptive_rho.scientific_neural_validator_v2 import verify_neural_model
from adaptive_rho.scientific_validator_request_v2 import _sha
from adaptive_rho.selection_rules import selection_rule, validation_selection_key


def checkpoint_payload(data):
    if type(data) is not bytes or not 0<len(data)<=1_000_000:
        raise ValueError('checkpoint byte budget')
    expected={'data.pkl','.format_version','.storage_alignment','byteorder','version','.data/serialization_id'}|{f'data/{i}' for i in range(14)}
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        entries=z.infolist()
        if len(entries)!=len(expected) or sum(e.file_size for e in entries)>1_000_000:
            raise ValueError('checkpoint archive budget')
        prefixes={e.filename.split('/',1)[0] for e in entries}
        if len(prefixes)!=1 or any(e.flag_bits&1 or e.compress_type!=zipfile.ZIP_STORED for e in entries):
            raise ValueError('unsupported checkpoint archive')
        names=[e.filename.partition('/')[2] for e in entries]
        if set(names)!=expected:raise ValueError('checkpoint members differ from fixed profile')
        result={name:z.read(e) for name,e in zip(names,entries)}
    if result['byteorder']!=b'little':raise ValueError('unsupported checkpoint byte order')
    return result


def verify_checkpoint_selection(model_bytes,accepted_bytes,checkpoints,metrics,contexts,candidates,labels,*,seeds,check_deadline):
    if (not isinstance(seeds,(tuple,list)) or len(seeds)!=3 or any(type(s) is not int or s<0 or s>=2**31 for s in seeds)
            or len(set(seeds))!=3 or not isinstance(checkpoints,dict) or set(checkpoints)!=set(seeds)
            or not isinstance(metrics,dict) or not isinstance(metrics.get('seed_results'),dict)
            or set(metrics['seed_results'])!={str(s) for s in seeds}):
        raise ValueError('checkpoint seed scope mismatch')
    rule = selection_rule(metrics)
    verify_neural_model(model_bytes,contexts,candidates,check_deadline=check_deadline)
    accepted=checkpoint_payload(accepted_bytes)
    weights=[('step_mean',False),('step_scale',False),('context_mean',False),('context_scale',False),
             ('onnx::MatMul_55',True),('phi.0.bias',False),('onnx::MatMul_56',True),('phi.2.bias',False),
             ('rho.0.weight',False),('rho.0.bias',False),('rho.2.weight',False),('rho.2.bias',False),
             ('rho.4.weight',False),('rho.4.bias',False)]
    validation=sorted((c for c in candidates if c['split']=='validation'),key=lambda c:c['candidate_id'])
    if len(validation)!=4 or len({c['context_id'] for c in validation})!=1 or len(labels)!=40:
        raise ValueError('validation dataset outside fixed profile')
    by_label={l['candidate_id']:l for l in labels}
    if len(by_label)!=40:raise ValueError('duplicate labels')
    target=np.array([by_label[c['candidate_id']]['exact_result']['exact_spectral_gap'] for c in validation],dtype=np.float32)
    if not np.all(np.isfinite(target)):raise ValueError('nonfinite target')
    results={}; payloads={}
    for seed in seeds:
        check_deadline()
        payload=checkpoint_payload(checkpoints[seed]);payloads[seed]=payload
        record=metrics['seed_results'][str(seed)]
        if record.get('checkpoint_sha256')!=_sha(checkpoints[seed]) or type(record.get('epochs')) is not int or not 1<=record['epochs']<=2:
            raise ValueError('checkpoint hash/epoch mismatch')
        model=onnx.load_model_from_string(model_bytes)
        params={p.name:p for p in model.graph.initializer}
        for i,(name,transpose) in enumerate(weights):
            p=params[name]; shape=tuple(p.dims); shape=shape[::-1] if transpose else shape
            if len(payload[f'data/{i}'])!=math.prod(shape)*4:raise ValueError('checkpoint tensor size mismatch')
            array=np.frombuffer(payload[f'data/{i}'],dtype='<f4').reshape(shape)
            if transpose:array=array.T
            p.CopyFrom(onnx.numpy_helper.from_array(array.copy(),name))
        proof=verify_neural_model(model.SerializeToString(),contexts,candidates,check_deadline=check_deadline,include_predictions=True)
        prediction=np.array([proof['candidate_scores'][c['candidate_id']] for c in validation],dtype=np.float32)
        def ranks(v):return np.array([sum(v<x)+(sum(v==x)+1)/2 for x in v])
        a,b=ranks(target),ranks(prediction)
        spearman=float(np.corrcoef(a,b)[0,1]) if np.std(a)>0 and np.std(b)>0 else None
        result={'mean_regret':float(target.max()-target[int(np.argmax(prediction))]),'spearman':spearman,
                'rmse':float(np.sqrt(np.mean((prediction-target)**2)))}
        for key,value in result.items():
            reported=record['validation'].get(key)
            if value is None:
                if reported is not None:raise ValueError('checkpoint validation metric mismatch')
            elif type(reported) not in (float,int) or not math.isfinite(reported) or abs(reported-value)>2e-6:
                raise ValueError('checkpoint validation metric mismatch')
        results[seed]=result
    # Historical artifacts without a marker retain their original producer rule.
    chosen=min(seeds,key=lambda s:validation_selection_key(results[s], rule))
    if type(metrics.get('accepted_seed')) is not int or metrics['accepted_seed']!=chosen or accepted!=payloads[chosen]:
        raise ValueError('accepted checkpoint differs from selected seed')
    published=onnx.load_model_from_string(model_bytes)
    for i,(name,transpose) in enumerate(weights):
        value=onnx.numpy_helper.to_array(next(p for p in published.graph.initializer if p.name==name))
        if transpose:value=value.T
        if value.tobytes()!=accepted[f'data/{i}']:raise ValueError('accepted ONNX differs from checkpoint')
    return {'validator':'bounded-checkpoint-selection.1','seeds_checked':3,'accepted_seed':chosen}
