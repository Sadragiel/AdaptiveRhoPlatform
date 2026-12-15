"""Recompute bounded policy decisions against accepted model/generation inputs.

Selection replay deliberately reuses the accepted selector implementation; this
is reproducibility/lineage verification, NOT an independent policy algorithm.
Neural normalization and NumPy parity are independently checked first.
"""
import math
import json
import onnxruntime as ort
from adaptive_rho.scientific_neural_validator_v2 import verify_neural_model


def verify_selection(model_bytes, contexts, candidates, settings, documents, *, check_deadline):
    from adaptive_rho.selection.selector import SelectorSettings, select_context
    if not isinstance(settings, dict) or set(settings) != set(SelectorSettings.__dataclass_fields__):
        raise ValueError('selection settings shape mismatch')
    fixed = {'allowed_r': [8], 'sample_counts': [64,128], 'sample_repeats': 2, 'probe_steps': 32, 'probe_repeats': 2,
             'candidate_root': 'artifacts/generation', 'model_root': 'artifacts/training', 'output_root': 'artifacts/selection'}
    for key, value in fixed.items():
        if type(settings[key]) is not type(value) or settings[key] != value:
            raise ValueError('selection outside bounded profile')
    if (type(settings['root_seed']) is not int or not 0 <= settings['root_seed'] < 2**63
            or type(settings['neural_top_k']) is not int or not 1 <= settings['neural_top_k'] <= 4
            or type(settings['exact_max_subgroup_order']) is not int or not 2 <= settings['exact_max_subgroup_order'] <= 10000
            or type(settings['enable_exact_oracle']) is not bool):
        raise ValueError('invalid selection limits')
    for value in [settings['tie_tolerance'],settings['confidence_half_width'],*settings['weights'].values()]:
        if type(value) not in (float,int) or not math.isfinite(value) or not 0 <= value <= 1:
            raise ValueError('invalid selection numeric setting')
    verify_neural_model(model_bytes, contexts, candidates, check_deadline=check_deadline)
    held = next(((i,c) for i,c in enumerate(contexts) if c['split']=='test'), None)
    if held is None or settings['context_indices'] != [held[0]]:
        raise ValueError('selection must use first held-out context')
    pool = [c for c in candidates if c['context_id'] == held[1]['context_id']]
    authored = next(c['candidate_id'] for c in pool if c['family']=='structured')
    if settings['hand_authored_candidate_ids'] != [authored]:
        raise ValueError('hand authored baseline mismatch')
    raw = dict(settings)
    for key in ('allowed_r','sample_counts','context_indices','hand_authored_candidate_ids'):
        raw[key] = tuple(raw[key])
    parsed = SelectorSettings(**raw).validate()
    options = ort.SessionOptions(); options.intra_op_num_threads=1; options.inter_op_num_threads=1
    options.execution_mode=ort.ExecutionMode.ORT_SEQUENTIAL
    session=ort.InferenceSession(model_bytes,sess_options=options,providers=['CPUExecutionProvider'])
    check_deadline()
    _, expected = select_context(held[1], pool, session, parsed)
    check_deadline()
    # Documents include policy hash, original candidate and complete executable
    # walk settings, including seed, tag map, feature flags and restart limits.
    if json.dumps(documents,sort_keys=True,allow_nan=False) != json.dumps(expected,sort_keys=True,allow_nan=False):
        raise ValueError('selected documents differ from bounded policy replay')
    return {'validator':'bounded-selection-replay.1','policy_outputs_checked':len(expected),
            'context_id':held[1]['context_id']}
