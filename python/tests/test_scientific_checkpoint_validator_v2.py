import base64
import io
import json
import zipfile
from pathlib import Path
import pytest
from test_scientific_dataset_validator_v2 import fixture as dataset
from test_scientific_neural_validator_v2 import inputs
from adaptive_rho.scientific_checkpoint_validator_v2 import verify_checkpoint_selection,checkpoint_payload


def fixture():
    root=Path(__file__).parent/'fixtures/scientific-checkpoints-v2'
    def read(name):return base64.b64decode(''.join(p.read_text().strip() for p in sorted(root.glob(name+'-*.b64'))))
    _,_,contexts,candidates,labels=dataset()
    return (inputs()[0],read('accepted'),{s:read('seed'+str(s)) for s in (17,29,43)},
            json.loads((root/'metrics.json').read_text()),contexts,candidates,labels)


def verify(*args):
    return verify_checkpoint_selection(*args,seeds=(17,29,43),check_deadline=lambda:None)


def test_three_saved_seeds_and_accepted_onnx():
    assert verify(*fixture())['accepted_seed']==29


def test_explicit_current_rule_checks_saved_checkpoint_metrics():
    args=list(fixture())
    args[3]['selection_rule_version']='validation-order.2'
    assert verify(*args)['accepted_seed']==29


def test_unknown_selection_rule_is_rejected():
    args=list(fixture())
    args[3]['selection_rule_version']='unknown'
    with pytest.raises(ValueError,match='selection rule'):
        verify(*args)


@pytest.mark.parametrize('key,value',[('rmse',.123),('mean_regret',.5),('spearman',-1.)])
def test_fabricated_validation_metric(key,value):
    args=list(fixture());args[3]['seed_results']['29']['validation'][key]=value
    with pytest.raises(ValueError):verify(*args)


def test_wrong_accepted_seed():
    args=list(fixture());args[3]['accepted_seed']=17
    with pytest.raises(ValueError):verify(*args)


def test_swapped_checkpoint():
    args=list(fixture());args[2][17]=args[2][43]
    with pytest.raises(ValueError):verify(*args)


def test_accepted_checkpoint_is_not_selected_one():
    args=list(fixture());args[1]=args[2][17]
    with pytest.raises(ValueError):verify(*args)


def test_unknown_archive_member_rejected():
    data=fixture()[1];stream=io.BytesIO(data)
    with zipfile.ZipFile(stream,'a') as z:z.writestr('unknown',b'bad')
    with pytest.raises(ValueError):checkpoint_payload(stream.getvalue())
