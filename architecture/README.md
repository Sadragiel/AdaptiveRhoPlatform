# Architecture

The platform is local-first and follows ports-and-adapters boundaries.
Mathematical libraries are pure inner layers; orchestration, persistence,
machine learning runtimes, command-line/UI hosts, and AWS are outer adapters.

## Dependency direction

```text
FieldArithmetic     Domain
       \            / | \
        Curves ------  |  Neural
           |           |
          Walks        |
           |           |
         Solvers       |
           |           |
        Parallel ------+
           \          /
            Experiments
             /   |   \
           CLI Worker ControlServer
```

The graph describes permitted compile-time direction, not completion. Step 01
contains contracts and empty boundaries only; algorithms arrive in their
numbered steps.

## Contract locations

- C# identifier value objects: `src/AdaptiveRho.Domain/Identifiers.cs`
- JSON Schema 2020-12 contracts: `schemas/v1/`
- conforming examples: `schemas/examples/v1/`
- architecture decisions: `architecture/decisions/`
