import base64
import json
import pytest
from test_scientific_training_chain_v2 import setup as training_setup
from adaptive_rho.scientific_evaluation_chain_v2 import verify_evaluation_chain
from adaptive_rho.scientific_validator_request_v2 import _sha

# Exact saved scientific-0D4Ah2/stage-settings.json bytes, no regeneration.
SETTINGS = base64.b64decode('eyJzY2hlbWFfdmVyc2lvbiI6IjEuMC4wIiwiZXZhbHVhdG9yX3ZlcnNpb24iOiJzdGVwMDcuMSIsImV4cGVyaW1lbnRfaWQiOiJ2Mi05ZWExZWZjNjc0OTU0NWUzOWRiYmMzNWZiODc4MzdlMSIsInJvb3Rfc2VlZCI6MjAyNjA5MDUwNywiaW5wdXRfcm9vdCI6ImFydGlmYWN0cy9nZW5lcmF0aW9uIiwib3V0cHV0X3Jvb3QiOiJhcnRpZmFjdHMvZXZhbHVhdGlvbiIsImV4YWN0X21heF9zdWJncm91cF9vcmRlciI6NDA5Niwic2FtcGxlX2NvdW50cyI6WzY0LDEyOF0sInJlcGVhdHMiOjIsImNvbmZpZGVuY2VfaGFsZl93aWR0aCI6MC4wMSwidG9wX2siOjEsIm51bWVyaWNhbF90b2xlcmFuY2UiOjFlLTEwLCJ0YWdfZnVuY3Rpb24iOiJzaGEyNTZfcG9pbnRfbW9kX3IiLCJ0YWdfbWFwcGluZyI6ImlkZW50aXR5In0=')


def setup(tamper=None):
    refs,read,_,kwargs,_ = training_setup(tamper)
    refs = refs[:2]; kwargs.pop('source_hash')
    kwargs['images'].pop('training'); kwargs['settings_hash'] = _sha(SETTINGS)
    calls = []
    def accepted(predecessors):
        assert predecessors == refs[:1]; calls.append(True)
    kwargs['check_accepted'] = accepted
    return refs,read,kwargs,calls


def test_saved_spectral_stage_through_authenticated_chain():
    refs,read,kwargs,calls=setup()
    result=verify_evaluation_chain(refs,read,SETTINGS,**kwargs)
    assert result['labels_checked']==40 and result['contexts_checked']==10
    assert result['runtime_verified'] is False and len(calls)==3


@pytest.mark.parametrize('kind',['gap','receipt','manifest','summary','extra_file','label_order','resume'])
def test_rehashed_outer_files_cannot_fake_acceptance(kind):
    def tamper(b):
        files=b['evaluation']
        if kind=='gap' or kind=='label_order':
            name='labels/000000.jsonl'; docs=[json.loads(line) for line in files[name].splitlines()]
            if kind=='gap': docs[0]['exact_result']['exact_spectral_gap']=.123
            else: docs.reverse()
            files[name]=('\n'.join(json.dumps(d) for d in docs)).encode()
        elif kind=='extra_file': files['unexpected.json']=b'{}'
        elif kind=='summary': files['accuracy-stability.json']=b'{}'
        elif kind=='resume':
            name='resume/000000.complete.json'; doc=json.loads(files[name]); doc['input_candidate_sha256']='sha256:'+'b'*64
            files[name]=json.dumps(doc).encode()
        else:
            name='manifest.json' if kind=='manifest' else 'v2-evaluation-lineage.json'
            doc=json.loads(files[name]); doc['label_rows']=39; files[name]=json.dumps(doc).encode()
            if kind=='manifest': files['manifest.sha256']=(_sha(files[name])+'  manifest.json\n').encode()
    refs,read,kwargs,_=setup(tamper)
    with pytest.raises(ValueError): verify_evaluation_chain(refs,read,SETTINGS,**kwargs)


def test_unapproved_settings_stop_before_reads():
    refs,_,kwargs,_=setup()
    settings=json.loads(SETTINGS); settings['repeats']=True; raw=json.dumps(settings).encode()
    kwargs['settings_hash']=_sha(raw)
    def no_read(*args): pytest.fail('read before settings validation')
    with pytest.raises(ValueError): verify_evaluation_chain(refs,no_read,raw,**kwargs)


def test_revision_change_after_numerics_refuses_verdict():
    refs,read,kwargs,_=setup(); calls=0
    def accepted(_):
        nonlocal calls
        calls+=1
        if calls==3: raise ValueError('stale campaign')
    kwargs['check_accepted']=accepted
    with pytest.raises(ValueError,match='stale campaign'):
        verify_evaluation_chain(refs,read,SETTINGS,**kwargs)


def test_wrong_host_settings_hash_never_reads():
    refs,_,kwargs,_=setup(); kwargs['settings_hash']='sha256:'+'b'*64
    def no_read(*args): pytest.fail('read before settings hash check')
    with pytest.raises(ValueError,match='settings integrity'):
        verify_evaluation_chain(refs,no_read,SETTINGS,**kwargs)
