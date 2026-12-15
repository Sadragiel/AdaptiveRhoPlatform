"""QA only: replay the four saved scientific fixtures and export immutable bytes.

No training, AWS or claim of live accepted database records. The receiving local
integration must label its parent-store port as simulated.
"""
import base64
import json
import sys
import time
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'python/tests'))
from test_scientific_selection_chain_v2 import setup
from test_scientific_generation_chain_v2 import SETTINGS as GENERATION
from test_scientific_evaluation_chain_v2 import SETTINGS as EVALUATION
from test_scientific_training_validator_v2 import fixture as training
from adaptive_rho.scientific_generation_chain_v2 import verify_generation_chain
from adaptive_rho.scientific_evaluation_chain_v2 import verify_evaluation_chain
from adaptive_rho.scientific_training_chain_v2 import verify_training_chain
from adaptive_rho.scientific_selection_chain_v2 import verify_selection_chain
from adaptive_rho.scientific_validator_request_v2 import _sha


def main():
    refs,read,selection,scope,_=setup()
    args,train_scope=training();settings=[GENERATION,EVALUATION,args[1],selection]
    validators=[verify_generation_chain,verify_evaluation_chain,verify_training_chain,verify_selection_chain]
    accepted=[];objects={};verdicts=[]
    def checked_read(key,version,cap):
        data=read(key,version,cap)
        identity=json.dumps([key,version],separators=(',',':'))
        if identity in objects:assert base64.b64decode(objects[identity])==data
        objects[identity]=base64.b64encode(data).decode();return data
    def check(predecessors):assert predecessors==accepted
    for i,validate in enumerate(validators):
        kwargs={k:scope[k] for k in ('campaign','configuration_hash','check_deadline')}
        kwargs.update(images={r['stage']:scope['images'][r['stage']] for r in refs[:i+1]},check_accepted=check,settings_hash=_sha(settings[i]))
        if i==2:kwargs['source_hash']=train_scope['source_hash']
        verdicts.append(validate(refs[:i+1],checked_read,settings[i],**kwargs));accepted.append(refs[i])
    out=ROOT/'artifacts/step14b'/('adaptive-lineage-fixture-'+str(time.time_ns()//1000000));out.mkdir()
    fixture=dict(schemaVersion='LOCAL_ADAPTIVE_LINEAGE_FIXTURE.1',cloud=False,parentStoreSimulated=True,refs=refs,
        images=scope['images'],objects=objects,verdicts=verdicts,campaign=scope['campaign'],configurationHash=scope['configuration_hash'])
    raw=json.dumps(fixture,separators=(',',':')).encode()
    with (out/'fixture.json').open('xb') as file:file.write(raw)
    print(json.dumps(dict(out=str(out),sha256=_sha(raw),stages=4,realSemanticReplay=True,cloud=False)))


if __name__=='__main__':main()
