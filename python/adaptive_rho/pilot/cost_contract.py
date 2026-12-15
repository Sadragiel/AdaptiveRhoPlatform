"""Validation for the frozen estimate carried in scientific pilot results."""
import re

_HASH = re.compile(r"sha256:[0-9a-f]{64}\Z")
_FIELDS = {
    "schema_version", "campaign", "profile_hash", "timing_profile_sha256",
    "source_envelope_sha256", "pilot_reservation_micro_usd", "maximum_micro_usd",
    "short_worker_seconds", "billing_verified",
}


def check_commissioning_cost(cost: dict, campaign: str, profile_hash: str) -> None:
    if type(cost) is not dict or set(cost) != _FIELDS:
        raise ValueError("invalid commissioning cost fields")
    if (cost["schema_version"] != "pilot-cost-estimate.2" or
            cost["campaign"] != campaign or
            cost["profile_hash"] != profile_hash or
            cost["billing_verified"] is not False):
        raise ValueError("commissioning cost identity mismatch")
    for key in ("profile_hash", "timing_profile_sha256", "source_envelope_sha256"):
        if not isinstance(cost[key], str) or not _HASH.fullmatch(cost[key]):
            raise ValueError("commissioning cost hash mismatch")
    reservation = cost["pilot_reservation_micro_usd"]
    maximum = cost["maximum_micro_usd"]
    short_seconds = cost["short_worker_seconds"]
    if (type(reservation) is not int or type(maximum) is not int or
            not 1 <= reservation <= maximum <= 1_000_000 or
            type(short_seconds) is not int or not 1 <= short_seconds <= 420):
        raise ValueError("commissioning cost exceeds approved bounds")
