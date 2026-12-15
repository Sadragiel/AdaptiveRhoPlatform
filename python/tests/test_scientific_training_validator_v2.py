import base64
import json
from pathlib import Path
import pytest
from test_scientific_checkpoint_validator_v2 import fixture as checkpoints
from test_scientific_dataset_validator_v2 import fixture as dataset
from adaptive_rho.scientific_training_validator_v2 import verify_training
from adaptive_rho.scientific_validator_request_v2 import _sha


def fixture():
    root = Path(__file__).parent/'fixtures/scientific-training-v2'
    def read(name):
        return base64.b64decode(''.join(p.read_text().strip() for p in sorted(root.glob(name+'-*.b64'))))
    names = {p.name.rsplit('-', 1)[0] for p in root.glob('*.b64')} - {'settings'}
    files = {name: read(name) for name in names}
    model, accepted, seeds, _, contexts, candidates, labels = checkpoints()
    files.update({'accepted-model.onnx': model, 'accepted-model.pt': accepted, 'dataset.npz': dataset()[0]})
    files.update({f'checkpoints/seed-{s}.pt': data for s, data in seeds.items()})
    settings = read('settings')
    kwargs = dict(campaign='v2-9ea1efc6749545e39dbbc35fb87837e1', settings_hash=_sha(settings),
        source_hash='sha256:e6da4b58116671aa5d37d29e3476f0f00403cf503f50eecde1766d98cdd7cc34',
        generation_hash='sha256:6bf7b0c594d45fb7eb29e87846fea094d58d1486229807843f38adf3311fa539',
        evaluation_hash='sha256:62fbcb013c20bf8c628e7d508370fbcc670bbd6d2d3324e8fb51938cfa1f9f8c',
        check_deadline=lambda: None)
    return [files, settings, contexts, candidates, labels], kwargs


def test_complete_saved_training_bundle():
    args, kwargs = fixture()
    result = verify_training(*args, **kwargs)
    assert result['selection']['accepted_seed'] == 29
    assert result['dataset']['rows_checked'] == 40
    assert not result['optimizer_history_verified']


def test_current_selection_rule_in_complete_bundle():
    args, kwargs = fixture()
    files=args[0]
    metrics=json.loads(files['metrics.json'])
    metrics['selection_rule_version']='validation-order.2'
    files['metrics.json']=json.dumps(metrics).encode()
    manifest=json.loads(files['manifest.json'])
    manifest['selection_rule_version']='validation-order.2'
    manifest['artifacts']['metrics.json']={'sha256':_sha(files['metrics.json']),'bytes':len(files['metrics.json'])}
    files['manifest.json']=json.dumps(manifest).encode()
    files['manifest.sha256']=(_sha(files['manifest.json'])+'  manifest.json\n').encode()
    receipt=json.loads(files['v2-training-lineage.json'])
    receipt['validation']['manifest_hash']=_sha(files['manifest.json'])
    files['v2-training-lineage.json']=json.dumps(receipt).encode()
    assert verify_training(*args,**kwargs)['selection']['accepted_seed']==29


def test_current_metrics_cannot_use_legacy_manifest():
    args, kwargs = fixture()
    files=args[0]
    metrics=json.loads(files['metrics.json'])
    metrics['selection_rule_version']='validation-order.2'
    files['metrics.json']=json.dumps(metrics).encode()
    with pytest.raises(ValueError,match='selection rule'):
        verify_training(*args,**kwargs)


@pytest.mark.parametrize('kind', ['missing', 'extra', 'manifest', 'receipt', 'host_source', 'host_settings', 'oversize'])
def test_reject_foreign_or_incomplete_bundle(kind):
    args, kwargs = fixture(); files = args[0]
    if kind == 'missing': del files['checkpoints/seed-17.pt']
    elif kind == 'extra': files['foreign.txt'] = b'bad'
    elif kind == 'manifest':
        manifest = json.loads(files['manifest.json']); manifest['accepted_seed'] = 17
        files['manifest.json'] = json.dumps(manifest).encode()
        files['manifest.sha256'] = (_sha(files['manifest.json'])+'  manifest.json\n').encode()
    elif kind == 'receipt':
        receipt = json.loads(files['v2-training-lineage.json']); receipt['model_sha256'] = 'sha256:'+'a'*64
        files['v2-training-lineage.json'] = json.dumps(receipt).encode()
    elif kind == 'host_source': kwargs['source_hash'] = 'sha256:'+'a'*64
    elif kind == 'host_settings': kwargs['settings_hash'] = 'sha256:'+'a'*64
    else: files['runtime.json'] = b'x'*1_000_001
    with pytest.raises(ValueError): verify_training(*args, **kwargs)
