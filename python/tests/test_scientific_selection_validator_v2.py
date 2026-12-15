import json
from pathlib import Path
import pytest
from test_scientific_neural_validator_v2 import inputs
from adaptive_rho.scientific_selection_validator_v2 import verify_selection


def fixture():
    root=Path(__file__).parent/'fixtures/scientific-selection-v2'
    settings=json.loads((root/'settings.json').read_text())
    docs={p.stem:json.loads(p.read_text()) for p in root.glob('*.json') if p.stem != 'settings'}
    return (*inputs(),settings,docs)


def test_all_six_saved_policy_documents():
    assert verify_selection(*fixture(),check_deadline=lambda:None)['policy_outputs_checked']==6


@pytest.mark.parametrize('mutate',[
    lambda d:d.pop('random'),
    lambda d:d['multi_criteria']['walk_configuration']['tag_mapping'].__setitem__(0,1),
    lambda d:d['multi_criteria']['walk_configuration']['feature_flags'].__setitem__('assert_invariant',0),
    lambda d:d['multi_criteria']['walk_configuration']['restart_policy'].__setitem__('max_restarts',999),
    lambda d:d['multi_criteria'].__setitem__('policy_hash','sha256:'+'0'*64)])
def test_policy_document_tampering(mutate):
    model,contexts,candidates,settings,docs=fixture(); mutate(docs)
    with pytest.raises(ValueError):
        verify_selection(model,contexts,candidates,settings,docs,check_deadline=lambda:None)


@pytest.mark.parametrize('key,value',[('probe_steps',999999),('neural_top_k',True),('context_indices',[0])])
def test_unapproved_profile(key,value):
    model,contexts,candidates,settings,docs=fixture(); settings[key]=value
    with pytest.raises(ValueError):
        verify_selection(model,contexts,candidates,settings,docs,check_deadline=lambda:None)
