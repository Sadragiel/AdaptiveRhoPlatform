import base64
import io
import json
import zipfile
from pathlib import Path
import numpy as np
import pytest
from test_scientific_neural_validator_v2 import inputs as generation_inputs
from adaptive_rho.scientific_dataset_validator_v2 import bounded_npz, verify_training_dataset


def fixture():
    root=Path(__file__).parent/'fixtures/scientific-dataset-v2'
    data=base64.b64decode(''.join(p.read_text().strip() for p in sorted(root.glob('data-*.b64'))))
    metadata=json.loads((root/'metadata.json').read_text())
    _,contexts,candidates=generation_inputs()
    labels=[v for i in range(10) for v in json.loads((root/f'labels-{i}.json').read_text())]
    return data,metadata,contexts,candidates,labels


def verify(data,metadata,contexts,candidates,labels):
    return verify_training_dataset(data,metadata,contexts,candidates,labels,
        generation_hash='sha256:6bf7b0c594d45fb7eb29e87846fea094d58d1486229807843f38adf3311fa539',
        evaluation_hash='sha256:62fbcb013c20bf8c628e7d508370fbcc670bbd6d2d3324e8fb51938cfa1f9f8c',check_deadline=lambda:None)


def repack(arrays):
    out=io.BytesIO();np.savez_compressed(out,**arrays);return out.getvalue()


def test_actual_saved_dataset():
    assert verify(*fixture())['split_rows']=={'train':32,'validation':4,'test':4}


@pytest.mark.parametrize('name',['steps','mask','context','target'])
def test_numeric_tensor_tampering(name):
    data,metadata,c,a,l=fixture(); arrays=bounded_npz(data);arrays[name].flat[0]+=1
    with pytest.raises(ValueError): verify(repack(arrays),metadata,c,a,l)


@pytest.mark.parametrize('name',['candidate_ids','context_ids','groups','splits'])
def test_row_identity_tampering(name):
    data,metadata,c,a,l=fixture();arrays=bounded_npz(data);arrays[name][0]='foreign'
    with pytest.raises(ValueError): verify(repack(arrays),metadata,c,a,l)


def test_foreign_metadata_manifest():
    data,metadata,c,a,l=fixture();metadata['candidate_manifest_hash']='sha256:'+'0'*64
    with pytest.raises(ValueError): verify(data,metadata,c,a,l)


def test_changed_source_label():
    data,metadata,c,a,l=fixture();l[0]['exact_result']['exact_spectral_gap']=.9
    with pytest.raises(ValueError): verify(data,metadata,c,a,l)


def test_object_tensor_rejected_without_pickle():
    arrays=bounded_npz(fixture()[0]);arrays['target']=np.array([{}]*40,dtype=object)
    with pytest.raises(ValueError): bounded_npz(repack(arrays))


def test_expansion_budget():
    arrays=bounded_npz(fixture()[0]);arrays['steps']=np.zeros((1000000,),dtype=np.float32)
    with pytest.raises(ValueError): bounded_npz(repack(arrays))


def test_shape_rejected():
    arrays=bounded_npz(fixture()[0]);arrays['steps']=arrays['steps'].reshape(40,256)
    with pytest.raises(ValueError): bounded_npz(repack(arrays))


def test_extra_archive_member():
    out=io.BytesIO(fixture()[0])
    with zipfile.ZipFile(out,'a') as z:z.writestr('../outside.npy',b'bad')
    with pytest.raises(ValueError):bounded_npz(out.getvalue())
