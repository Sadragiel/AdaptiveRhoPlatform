import base64
import json
from pathlib import Path
import pytest
from test_scientific_selection_chain_v2 import setup as selection_setup
from adaptive_rho.scientific_result_chain_v2 import verify_result_chain
from adaptive_rho.scientific_reduction_worker_v2 import build_report
from adaptive_rho.scientific_validator_request_v2 import _sha


def setup(reduction=False, tamper=None):
    raw=base64.b64decode((Path(__file__).parent/'fixtures/scientific-result-chain-v2/aggregate.b64').read_text())
    aggregate=json.loads(raw); config=aggregate['configuration_hash']; calls=[]
    settings=json.dumps({'schema_version':'2.0.0','experiment_id':aggregate['experiment_id'],
        'configuration_hash':config,'kind':'local-two-process-smoke'}).encode()
    def add(b):
        b['execution']={'manifest.json':b'{"schema_version":"2.0.0","kind":"local-two-process-smoke","partition_count":2}',
                        'result.json':raw}
        if reduction:
            held=json.loads(b['selection']['v2-held-out.json']); context=json.loads(b['generation'][held['context_path']])
            # Current worker report over existing saved execution; no new Rho run.
            report=json.dumps(build_report(json.loads(settings),context,aggregate,_sha(b['training']['accepted-model.onnx']))).encode()
            receipt=json.dumps({'schema_version':'2.0.0','stage':'reduction','experiment_id':aggregate['experiment_id'],
                'settings_sha256':_sha(settings),'result_sha256':_sha(report),'solver_equation_verified':True}).encode()
            b['reduction']={'result.json':report,'v2-reduction-lineage.json':receipt}
        if tamper: tamper(b)
    refs,read,_,kwargs,_=selection_setup(add,configuration_hash=config)
    kwargs.pop('settings_hash'); kwargs.update(policy='multi_criteria',cloud_execution=False)
    def accepted(predecessors): assert predecessors==refs[:-1]; calls.append('accepted')
    def provenance(ref,files):
        assert ref==refs[-1] and files['result.json']==raw
        calls.append('simulated-provenance')
    kwargs['check_accepted']=accepted; kwargs['check_execution']=provenance
    if reduction: kwargs.update(reduction_settings=settings,reduction_settings_hash=_sha(settings))
    return refs,read,kwargs,calls


@pytest.mark.parametrize('reduction',[False,True])
def test_saved_execution_bound_to_selection_and_report(reduction):
    refs,read,kwargs,calls=setup(reduction)
    result=verify_result_chain(refs,read,**kwargs)
    assert result['result']['discrete_log']=='23'
    assert calls.count('accepted')==3
    assert ('simulated-provenance' in calls) is (not reduction)


@pytest.mark.parametrize('field,value',[('selected_policy_sha256','sha256:'+'a'*64),('curve_id','foreign'),
    ('subgroup_id','foreign'),('discrete_log','24')])
def test_execution_identity_or_answer_substitution(field,value):
    def tamper(b):
        doc=json.loads(b['execution']['result.json']); doc['solver_results'][0][field]=value
        b['execution']['result.json']=json.dumps(doc).encode()
    refs,read,kwargs,_=setup(tamper=tamper)
    with pytest.raises(ValueError): verify_result_chain(refs,read,**kwargs)


def test_missing_provenance_verifier():
    refs,_,kwargs,_=setup(); kwargs['check_execution']=None
    def no_read(*_): pytest.fail('read before host capability check')
    with pytest.raises(ValueError): verify_result_chain(refs,no_read,**kwargs)


def test_denied_provenance_does_not_return_success():
    refs,read,kwargs,_=setup()
    def denied(*_): raise PermissionError('AccessDenied')
    kwargs['check_execution']=denied
    with pytest.raises(PermissionError): verify_result_chain(refs,read,**kwargs)


def test_local_result_cannot_be_labeled_cloud():
    refs,read,kwargs,_=setup(); kwargs['cloud_execution']=True
    with pytest.raises(ValueError): verify_result_chain(refs,read,**kwargs)


def test_reduction_cannot_claim_free_billing():
    def tamper(b):
        report=json.loads(b['reduction']['result.json']); report['billing_usd']=0
        raw=json.dumps(report).encode(); b['reduction']['result.json']=raw
        receipt=json.loads(b['reduction']['v2-reduction-lineage.json']); receipt['result_sha256']=_sha(raw)
        b['reduction']['v2-reduction-lineage.json']=json.dumps(receipt).encode()
    refs,read,kwargs,_=setup(True,tamper)
    with pytest.raises(ValueError): verify_result_chain(refs,read,**kwargs)
