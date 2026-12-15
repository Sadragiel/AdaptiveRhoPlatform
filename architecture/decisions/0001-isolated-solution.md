# ADR 0001: Isolated solution and directory boundaries

- Status: Accepted
- Date: 2026-09-05

## Context

Historical code and article artifacts must remain reproducible and immutable.

## Decision

`AdaptiveRhoPlatform.sln` owns all new C# code. New Python, schemas,
configuration, infrastructure, scripts, and artifacts remain below
`AdaptiveRhoPlatform/`. Historical assemblies may be inspected only as
read-only references and are never referenced by a new project.

## Consequences

Duplication during migration is preferable to coupling. Cross-implementation
parity is established with fixtures and tests, not binary references.
