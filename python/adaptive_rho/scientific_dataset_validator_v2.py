"""Verify bounded NPZ tensors against accepted generation and spectral labels.

No pickle/object arrays, archive extraction, filesystem access or training.
Inputs/manifest hashes must come from accepted ancestry, not worker claims.
"""
import io
import json
import math
import re
import zipfile
import numpy as np
from adaptive_rho.scientific_validator_request_v2 import _json, _sha
from adaptive_rho.scientific_semantic_validator_v2 import _integer

STEP_NAMES=['alpha_over_q','beta_over_q','x_over_p','y_over_p']
CONTEXT_NAMES=['field_bits_over_20','subgroup_bits_over_20','r_is_8','r_is_16','r_is_32','r_is_64',
               'family_is_random','model_is_edwards_convertible']
SHAPES={'steps':(40,64,4),'mask':(40,64),'context':(40,8),'target':(40,),
        'candidate_ids':(40,),'context_ids':(40,),'groups':(40,),'splits':(40,),'metadata':()}


def bounded_npz(data):
    if type(data) is not bytes or not 0<len(data)<=1_000_000:
        raise ValueError('invalid dataset byte budget')
    arrays={}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries=archive.infolist()
        if len(entries)!=9 or {e.filename for e in entries}!={k+'.npy' for k in SHAPES}:
            raise ValueError('invalid dataset archive membership')
        if sum(e.file_size for e in entries)>1_000_000:
            raise ValueError('dataset expanded byte budget exceeded')
        for entry in entries:
            if entry.flag_bits & 1 or entry.compress_type not in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED):
                raise ValueError('unsupported dataset archive encoding')
            content=archive.read(entry)
            stream=io.BytesIO(content)
            version=np.lib.format.read_magic(stream)
            if version not in ((1,0),(2,0)):
                raise ValueError('unsupported NPY version')
            reader=np.lib.format.read_array_header_1_0 if version==(1,0) else np.lib.format.read_array_header_2_0
            shape,fortran,dtype=reader(stream,max_header_size=4096)
            name=entry.filename[:-4]
            if shape!=SHAPES[name] or fortran or dtype.hasobject:
                raise ValueError('invalid tensor header')
            if name in ('steps','mask','context','target'):
                if dtype!=np.dtype('<f4'):
                    raise ValueError('dataset numeric dtype mismatch')
            elif dtype.kind!='U' or dtype.itemsize> (100_000 if name=='metadata' else 2048):
                raise ValueError('dataset text dtype mismatch')
            if len(content)-stream.tell()!=math.prod(shape)*dtype.itemsize:
                raise ValueError('dataset payload length mismatch')
            arrays[name]=np.load(io.BytesIO(content),allow_pickle=False,max_header_size=4096)
    return arrays


def verify_training_dataset(data, metadata, contexts, candidates, labels, *, generation_hash, evaluation_hash, check_deadline):
    if (not callable(check_deadline) or not isinstance(metadata,dict)
            or not isinstance(contexts,list) or len(contexts)!=10
            or not isinstance(candidates,list) or len(candidates)!=40 or not isinstance(labels,list) or len(labels)!=40
            or any(not isinstance(h,str) or not re.fullmatch(r'sha256:[a-f0-9]{64}',h) for h in (generation_hash,evaluation_hash))):
        raise ValueError('invalid dataset scope')
    check_deadline()
    arrays=bounded_npz(data)
    ctx={c['context_id']:c for c in contexts}; lab={l['candidate_id']:l for l in labels}
    if len(ctx)!=10 or len(lab)!=40 or len({c['candidate_id'] for c in candidates})!=40:
        raise ValueError('duplicate dataset join identity')
    expected={k:np.zeros(SHAPES[k],dtype=np.float32) for k in ('steps','mask','context','target')}
    ids=[]; context_ids=[]; groups=[]; splits=[]
    for i,candidate in enumerate(sorted(candidates,key=lambda c:c['candidate_id'])):
        check_deadline()
        context=ctx.get(candidate['context_id']); label=lab.get(candidate['candidate_id'])
        if (context is None or label is None or type(candidate.get('r')) is not int or candidate['r']!=8
                or not isinstance(candidate.get('steps'),list) or len(candidate['steps'])!=8):
            raise ValueError('dataset source mismatch')
        for key in ('context_id','curve_id','subgroup_id','split'):
            if candidate[key]!=context[key] or label[key]!=context[key]:
                raise ValueError('cross-context/split dataset join')
        if label['configuration_hash']!=candidate['configuration_hash'] or label['exact_result']['status']!='ok':
            raise ValueError('dataset label mismatch')
        p,q=_integer(context['modulus'],2047),_integer(context['subgroup_order'],4096)
        if p<256 or q<2: raise ValueError('dataset group bound')
        for j,s in enumerate(candidate['steps']):
            expected['steps'][i,j]=[_integer(s['alpha'],q-1)/q,_integer(s['beta'],q-1)/q,
                                    _integer(s['x'],p-1)/p,_integer(s['y'],p-1)/p]
        expected['mask'][i,:8]=1
        expected['context'][i]=[p.bit_length()/20,math.ceil(math.log2(q))/20,1,0,0,0,
                                float(candidate['family']=='random'),float(context['model_mode']=='edwards_convertible')]
        gap=label['exact_result']['exact_spectral_gap']
        if type(gap) not in (float,int) or not math.isfinite(gap) or not 0<=gap<=1:
            raise ValueError('invalid dataset label value')
        expected['target'][i]=gap
        ids.append(candidate['candidate_id']);context_ids.append(candidate['context_id'])
        groups.append(candidate['context_id']+':r8');splits.append(candidate['split'])
    for name,value in expected.items():
        if not np.array_equal(arrays[name],value):
            raise ValueError('dataset tensor differs from accepted sources')
    for name,value in [('candidate_ids',ids),('context_ids',context_ids),('groups',groups),('splits',splits)]:
        if arrays[name].tolist()!=value:
            raise ValueError('dataset row identity mismatch')
    split_rows={s:splits.count(s) for s in ('train','validation','test')}
    if split_rows!={'train':32,'validation':4,'test':4}:
        raise ValueError('dataset split envelope mismatch')
    expected_metadata={'candidate_manifest_hash':generation_hash,'label_manifest_hash':evaluation_hash,'rows':40,
        'step_feature_names':STEP_NAMES,'context_feature_names':CONTEXT_NAMES,
        'forbidden_features':['validation_scalar','exact_*','sampled_*','predicted_*'],
        'split_rows':split_rows,'split_contexts':{s:sorted({cid for cid,v in zip(context_ids,splits) if v==s}) for s in split_rows},
        'replication_policy':'test contexts are loaded but not evaluated until model selection is frozen'}
    canonical=lambda v:json.dumps(v,sort_keys=True,allow_nan=False)
    if (canonical(_json(str(arrays['metadata'].item())))!=canonical(expected_metadata)
            or canonical(metadata)!=canonical({**expected_metadata,'dataset_sha256':_sha(data)})):
        raise ValueError('dataset metadata/ancestry mismatch')
    check_deadline()
    return {'validator':'bounded-training-dataset.1','rows_checked':40,'dataset_sha256':_sha(data),'split_rows':split_rows}
