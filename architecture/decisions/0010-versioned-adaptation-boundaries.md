# ADR 0010: No unversioned mid-trajectory iteration changes

- Status: Accepted
- Date: 2026-09-05

## Decision

A walk binds permanently to one `configuration_hash`. Adaptive decisions may
select a new configuration only at a recorded boundary such as a new walk or
restart epoch. Existing trajectories are never silently reinterpreted under a
new iteration function.

Every distinguished point and metric records walk, experiment, context,
subgroup, and configuration identity. Boundary transitions are durable events
with old/new hashes and a deterministic reason code.
