import base64
import json
from pathlib import Path
import numpy as np
import onnx
import pytest
from test_scientific_generation_validator_v2 import fixture
from adaptive_rho.scientific_neural_validator_v2 import verify_neural_model


def inputs():
    manifest, files = fixture()
    contexts = [json.loads(files[e['context_path']]) for e in manifest['entries']]
    candidates = [json.loads(v) for e in manifest['entries'] for v in files[e['candidate_path']].splitlines()]
    model = base64.b64decode((Path(__file__).parent/'fixtures/scientific-model-v2.b64').read_text())
    return model, contexts, candidates


def verify(model, contexts, candidates):
    return verify_neural_model(model, contexts, candidates, check_deadline=lambda:None)


def test_saved_model_normalization_and_numpy_parity():
    result = verify(*inputs())
    assert result['train_rows'] == 32 and result['rows_checked'] == 40
    assert result['maximum_absolute_error'] < 2e-6


@pytest.mark.parametrize('name', ['step_mean','step_scale','context_mean','context_scale'])
def test_forged_normalization(name):
    data, contexts, candidates = inputs()
    model = onnx.load_model_from_string(data)
    item = next(v for v in model.graph.initializer if v.name == name)
    item.CopyFrom(onnx.numpy_helper.from_array(onnx.numpy_helper.to_array(item)+np.float32(.1),name))
    with pytest.raises(ValueError, match='normalization'):
        verify(model.SerializeToString(), contexts, candidates)


@pytest.mark.parametrize('mutation', [
    lambda m: setattr(m.graph.node[0], 'op_type', 'Add'),
    lambda m: setattr(m.graph.node[0], 'domain', 'custom'),
    lambda m: setattr(m.graph.initializer[0], 'data_location', onnx.TensorProto.EXTERNAL),
    lambda m: m.graph.initializer[0].dims.__setitem__(0, 999999),
])
def test_unapproved_graph_or_external_tensor(mutation):
    data, contexts, candidates = inputs()
    model = onnx.load_model_from_string(data); mutation(model)
    with pytest.raises(ValueError):
        verify(model.SerializeToString(), contexts, candidates)


def test_nan_weights_rejected_before_inference():
    data, contexts, candidates = inputs()
    model = onnx.load_model_from_string(data)
    item = model.graph.initializer[4]
    item.CopyFrom(onnx.numpy_helper.from_array(np.full(tuple(item.dims), np.nan, np.float32), item.name))
    with pytest.raises(ValueError, match='nonfinite'):
        verify(model.SerializeToString(), contexts, candidates)


def test_deadline_before_parsing():
    def deadline(): raise TimeoutError('expired')
    with pytest.raises(TimeoutError):
        verify_neural_model(*inputs(), check_deadline=deadline)


def test_invalid_candidate_membership():
    data, contexts, candidates = inputs(); candidates[1] = candidates[0]
    with pytest.raises(ValueError): verify(data, contexts, candidates)


def test_cross_split_candidate_rejected():
    data, contexts, candidates = inputs(); candidates[0]['split'] = 'test'
    with pytest.raises(ValueError): verify(data, contexts, candidates)
