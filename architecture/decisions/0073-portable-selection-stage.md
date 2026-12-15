# ADR0073: portable bounded selection

The selection validator accepts an explicit workspace, preserving solution-root
discovery for old callers. Scientific selection uses fixed materialized ancestor
paths, fixed small smoke limits, the first test-split context in source ordering
and its structured baseline. It reuses real selector/model/math validation.
An exclusive start marker and absent-output requirement prevent replay overwrite.
Input inventories and settings hashes are checked before/after selection.

This module does not dispatch, read S3, claim campaigns or publish/accept output.
Host must enforce deadline/memory/cancellation and verified input materialization.
The local verifier runs a real isolated Python child with a 60s timeout, retains
outputs and proves replay refusal. It uses the original fixture's model, not a
claim of downstream execution with a newly trained model. Runtime composition
with the v2 bootstrap/claim/monitor/publisher remains required.
