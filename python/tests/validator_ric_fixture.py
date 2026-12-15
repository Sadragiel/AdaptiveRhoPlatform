"""Test-only RIC handler: real application, saved data and explicit S3 double."""
import json
from test_scientific_validator_handler_v2 import fixture
from adaptive_rho.scientific_validator_handler_v2 import make_handler


def handler(event, context):
    _, _, params = fixture(0)
    return make_handler(**params)(json.dumps(event).encode(), context)
