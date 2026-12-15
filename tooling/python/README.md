# Readiness Python environment

This environment is isolated from all historical article experiments. It is a
verified Step 00 capability baseline, not the final ML package definition.

Create and verify it from the repository root:

```powershell
py -3.12 -m venv .\AdaptiveRhoPlatform\.venv
& .\AdaptiveRhoPlatform\.venv\Scripts\python.exe -m pip install --upgrade pip
& .\AdaptiveRhoPlatform\.venv\Scripts\python.exe -m pip install -r .\AdaptiveRhoPlatform\tooling\python\requirements-readiness.lock
& .\AdaptiveRhoPlatform\.venv\Scripts\python.exe -m pip check
```

CPU PyTorch is mandatory and reproducible. CUDA is optional and must be
validated as a separate environment/lock before it is used for evidence.

