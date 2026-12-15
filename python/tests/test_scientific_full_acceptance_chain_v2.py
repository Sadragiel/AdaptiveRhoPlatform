"""Saved-data six-stage integration; version store and cloud provenance are doubles."""
from test_scientific_result_chain_v2 import setup
from test_scientific_generation_chain_v2 import SETTINGS as GENERATION
from test_scientific_evaluation_chain_v2 import SETTINGS as EVALUATION
from test_scientific_training_validator_v2 import fixture as training
from test_scientific_selection_chain_v2 import setup as selection
from adaptive_rho.scientific_generation_chain_v2 import verify_generation_chain
from adaptive_rho.scientific_evaluation_chain_v2 import verify_evaluation_chain
from adaptive_rho.scientific_training_chain_v2 import verify_training_chain
from adaptive_rho.scientific_selection_chain_v2 import verify_selection_chain
from adaptive_rho.scientific_result_chain_v2 import verify_result_chain
from adaptive_rho.scientific_validator_request_v2 import _sha


def test_one_versioned_graph_accepted_in_six_stage_order():
    refs,read,scope,_=setup(reduction=True)
    train_args,train_scope=training()
    settings=[GENERATION,EVALUATION,train_args[1],selection()[2]]
    validators=[verify_generation_chain,verify_evaluation_chain,verify_training_chain,verify_selection_chain]
    accepted=[]; verdicts=[]; observations=[]
    def check(predecessors): assert predecessors==accepted
    def observed(ref,files):
        assert ref==refs[4] and 'result.json' in files
        observations.append('simulated local two-process observation')
    for i,ref in enumerate(refs):
        kwargs={k:scope[k] for k in ('campaign','configuration_hash','check_deadline')}
        kwargs.update(images={r['stage']:scope['images'][r['stage']] for r in refs[:i+1]},check_accepted=check)
        if i<4:
            kwargs['settings_hash']=_sha(settings[i])
            if i==2: kwargs['source_hash']=train_scope['source_hash']
            result=validators[i](refs[:i+1],read,settings[i],**kwargs)
        else:
            kwargs.update(policy='multi_criteria',cloud_execution=False,check_execution=observed)
            if i==5:
                kwargs.update(reduction_settings=scope['reduction_settings'],
                              reduction_settings_hash=scope['reduction_settings_hash'])
            result=verify_result_chain(refs[:i+1],read,**kwargs)
        verdicts.append(result); accepted.append(ref)
    assert len(verdicts)==6 and len(observations)==1
    assert verdicts[2]['selection']['accepted_seed']==29
    assert verdicts[4]['result']['discrete_log']==verdicts[5]['result']['discrete_log']=='23'
    assert verdicts[5]['result']['billing_verified'] is False
