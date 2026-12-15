import json
import pytest
from adaptive_rho.pilot.capsule import build
from test_pilot_campaign import profile


def test_capsule_is_one_common_exact_stage_configuration(tmp_path):
    p=profile(); source=tmp_path/"profile.json";source.write_text(json.dumps(p))
    manifest=build(p,"v2-pilot-fixture",tmp_path/"capsule",source)
    capsule=json.loads((tmp_path/"capsule/capsule.json").read_text())
    assert set(capsule)=={"schema_version","experiment_id","profile","profile_hash","compiled_settings"}
    assert capsule["compiled_settings"]["profile_hash"]==capsule["profile_hash"]
    assert capsule["compiled_settings"]["generation"]["experiment_id"]=="v2-pilot-fixture"
    assert manifest["publication_authorized"] is False and manifest["launch_authorized"] is False
    with pytest.raises(ValueError,match="new"):
        build(p,"v2-pilot-fixture",tmp_path/"capsule",source)


def test_capsule_refuses_calibration_or_non_v2_identity(tmp_path):
    p=profile();p["data_role"]="calibration"
    with pytest.raises(ValueError,match="holdout"):
        build(p,"v2-x",tmp_path/"a")
    p["data_role"]="pilot_holdout"
    with pytest.raises(ValueError,match="holdout"):
        build(p,"pilot-x",tmp_path/"b")
