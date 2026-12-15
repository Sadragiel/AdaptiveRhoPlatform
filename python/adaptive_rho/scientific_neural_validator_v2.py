"""Bounded ONNX normalization and independent inference parity for smoke model.

Requires authenticated and mathematically accepted generation inputs. Does NOT
prove optimizer history, seed selection or regression metrics. No pickle load,
training, filesystem access, arbitrary graph execution or AWS calls.
"""
import hashlib
import math
import numpy as np
import onnx
import onnxruntime as ort
from adaptive_rho.scientific_semantic_validator_v2 import _integer

GRAPH = '9a81ee466c709641e050b2e4dd283ad4042b2e54ac9c8ed05819e8e4e21158c2'


def verify_neural_model(model_bytes, contexts, candidates, *, check_deadline, include_predictions=False):
    if (type(model_bytes) is not bytes or not 0 < len(model_bytes) <= 1_000_000
            or not isinstance(contexts, list) or len(contexts) != 10
            or not isinstance(candidates, list) or len(candidates) != 40 or not callable(check_deadline)):
        raise ValueError('invalid bounded neural input')
    check_deadline()
    model = onnx.load_model_from_string(model_bytes)
    if model.functions or [(v.domain, v.version) for v in model.opset_import] != [('', 18)]:
        raise ValueError('unsupported model functions/opset')
    graph = onnx.GraphProto(); graph.CopyFrom(model.graph)
    if len(graph.initializer) != 14 or len(graph.node) != 34 or graph.sparse_initializer:
        raise ValueError('unexpected model structure')
    parameters = {}
    for value in graph.initializer:
        if (value.external_data or value.data_location != onnx.TensorProto.DEFAULT
                or value.data_type != onnx.TensorProto.FLOAT or not value.dims
                or any(d <= 0 or d > 64 for d in value.dims) or math.prod(value.dims) > 4096
                or value.name in parameters):
            raise ValueError('invalid model tensor')
        array = onnx.numpy_helper.to_array(value)
        if not np.all(np.isfinite(array)):
            raise ValueError('nonfinite model tensor')
        parameters[value.name] = array.copy()
        name, dims, kind = value.name, list(value.dims), value.data_type
        value.Clear(); value.name = name; value.dims.extend(dims); value.data_type = kind
    # Pins every operator, edge, attribute, input/output shape and tensor shape.
    # Learned tensor values alone may change. No external/Loop/custom-op graph.
    if hashlib.sha256(graph.SerializeToString(deterministic=True)).hexdigest() != GRAPH:
        raise ValueError('model graph differs from audited hidden8 profile')
    onnx.checker.check_model(model, full_check=True)
    by_context = {}
    for c in contexts:
        if not isinstance(c, dict) or not isinstance(c.get('context_id'), str) or c['context_id'] in by_context:
            raise ValueError('invalid context membership')
        by_context[c['context_id']] = c
    ids = [c.get('candidate_id') if isinstance(c, dict) else None for c in candidates]
    if any(not isinstance(i, str) for i in ids) or len(set(ids)) != 40:
        raise ValueError('invalid candidate membership')
    steps = np.zeros((40, 64, 4), dtype=np.float32)
    mask = np.zeros((40, 64), dtype=np.float32)
    features = np.zeros((40, 8), dtype=np.float32)
    train = []
    coverage = {i: 0 for i in by_context}
    for row, candidate in enumerate(sorted(candidates, key=lambda c: c['candidate_id'])):
        check_deadline()
        c = by_context.get(candidate.get('context_id'))
        if (c is None or c.get('split') not in ('train', 'validation', 'test') or candidate.get('split') != c['split']
                or type(candidate.get('r')) is not int or candidate['r'] != 8
                or not isinstance(candidate.get('steps'), list) or len(candidate['steps']) != 8
                or candidate.get('family') not in ('random', 'structured')):
            raise ValueError('candidate tensor contract mismatch')
        coverage[c['context_id']] += 1
        p, q = _integer(c['modulus'], 2047), _integer(c['subgroup_order'], 4096)
        if p < 256 or q < 2:
            raise ValueError('invalid field bounds')
        for j, s in enumerate(candidate['steps']):
            steps[row,j] = [_integer(s['alpha'],q-1)/q, _integer(s['beta'],q-1)/q,
                            _integer(s['x'],p-1)/p, _integer(s['y'],p-1)/p]
        mask[row,:8] = 1
        features[row] = [p.bit_length()/20, math.ceil(math.log2(q))/20, 1,0,0,0,
                         float(candidate['family']=='random'), float(c['model_mode']=='edwards_convertible')]
        if c['split'] == 'train':
            train.append(row)
    if any(v != 4 for v in coverage.values()) or len(train) < 8 or len(train) > 32:
        raise ValueError('invalid grouped train coverage')
    active_train = steps[train,:8,:].reshape(-1,4)
    # PyTorch uses sample std (correction=1), not population std.
    expected = {'step_mean': active_train.mean(axis=0).reshape(1,1,4),
                'step_scale': np.maximum(active_train.std(axis=0,ddof=1),1e-6).reshape(1,1,4),
                'context_mean': features[train].mean(axis=0).reshape(1,8),
                'context_scale': np.maximum(features[train].std(axis=0,ddof=1),1e-6).reshape(1,8)}
    for name, value in expected.items():
        if not np.allclose(parameters[name], value, rtol=1e-5, atol=2e-7):
            raise ValueError('model normalization differs from train-only statistics')
    def independent(x):
        x = (x-parameters['step_mean'])/parameters['step_scale']
        x = np.maximum(x @ parameters['onnx::MatMul_55'] + parameters['phi.0.bias'],0)
        x = np.maximum(x @ parameters['onnx::MatMul_56'] + parameters['phi.2.bias'],0)
        pooled = np.concatenate((x[:,:8].mean(axis=1), x[:,:8].max(axis=1),
                                (features-parameters['context_mean'])/parameters['context_scale']),axis=1)
        for layer in (0,2,4):
            pooled = pooled @ parameters[f'rho.{layer}.weight'].T + parameters[f'rho.{layer}.bias']
            if layer != 4:
                pooled = np.maximum(pooled,0)
        return pooled[:,0]
    reference = independent(steps)
    options = ort.SessionOptions(); options.intra_op_num_threads = 1; options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    check_deadline()
    session = ort.InferenceSession(model_bytes, sess_options=options, providers=['CPUExecutionProvider'])
    actual = session.run(['score'], {'steps': steps, 'mask': mask, 'context': features})[0]
    check_deadline()
    if actual.shape != (40,) or not np.all(np.isfinite(actual)) or not np.all(np.isfinite(reference)):
        raise ValueError('invalid model output')
    error = float(np.max(np.abs(actual-reference)))
    if error > 2e-6:
        raise ValueError('independent inference parity failed')
    permuted = steps.copy(); permuted[:,:8] = permuted[:,:8][:,::-1]
    shuffled = session.run(['score'], {'steps': permuted, 'mask': mask, 'context': features})[0]
    check_deadline()
    if not np.all(np.isfinite(shuffled)) or np.max(np.abs(shuffled-actual)) > 2e-6:
        raise ValueError('permutation invariance failed')
    result = {'validator': 'bounded-neural-parity.1', 'model_sha256': 'sha256:'+hashlib.sha256(model_bytes).hexdigest(),
            'rows_checked': 40, 'train_rows': len(train), 'maximum_absolute_error': error}
    if include_predictions:
        result['candidate_scores'] = {key:float(value) for key,value in zip(sorted(ids),reference)}
    return result
