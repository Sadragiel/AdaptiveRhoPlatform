# Infrastructure boundary

This directory contains the TypeScript AWS CDK application for the isolated
Adaptive Rho control plane. Local domain projects do not depend on it.

Local validation only:

```powershell
npm ci
npm run validate
```

From the project root, the complete Step 13 offline gate is:

```powershell
.\scripts\test-step13.ps1
```

Design, cost assumptions, and the separately blocked deployment gate are in
`docs/aws/`. Generated synth output uses a dummy account context and is ignored.

`cdk synth` is not deployment authority. Do not run `cdk bootstrap`, `deploy`,
or `destroy` until the separate cloud deployment gate has passed and the user
has explicitly approved the exact synthesized resources and IAM actions.
