# 0099: typed coordinator contract and six-stage semantic dispatch

2026-09-14. Local-only implementation; no cloud calls or changes.

The Node builder emits a bounded exact five-field contract: schema_version,
stage, experiment_id, configuration_hash and ordered refs. Every ref is parsed
against the campaign, configuration and expected predecessor stage. No callback
token, bucket, executable or worker-selected settings may enter this contract.
Shape validation does not establish acceptance; controller state checks remain
mandatory around invocation and conditional commit.

Python dispatch parses the contract with duplicate-key rejection and joins it
to host-owned ValidatorScope. It routes to the real generation, evaluation,
training, selection, execution and reduction chain implementations. Settings,
hashes, image pins, selected policy and execution environment come from that
scope, not the event. Scope is copied before dispatch. Missing acceptance or
execution provenance callbacks fail before object reads. Those callbacks are
still actual host integration dependencies, not fulfilled by this dispatcher.

Evidence: Python3.12.10, Node build PASS. Six new dispatcher tests PASS including
the saved six-stage graph with accepted seed29 and x=23. Full Python284PASS in
7.59s, exit0. Two Node contract tests PASS, exit0. Docker read-only preflight:
29.6.1 linux x86_64. Disk59.25GB free. Historical dirty files unchanged.
No new generation/training/Pollard run; saved-data checks only. Local storage
and execution-provenance ports in tests are expressly doubles.

Remaining: production host scope acquisition and controller provenance split;
bounded Lambda handler/package/serialization parity; real invocation and durable
acceptance composition; invocation budget/uncertainty accounting; authorized
cloud tests. Step14B remains IN_PROGRESS, not ready for pilot launch.
