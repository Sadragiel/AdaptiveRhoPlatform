# ADR 0007: AWS CDK as infrastructure-as-code tool

- Status: Accepted
- Date: 2026-09-05

## Decision

Use project-local pinned AWS CDK v2 with TypeScript for AWS infrastructure.
Terraform is not used in parallel. CDK code begins in Step 13 and remains an
outer adapter.

`cdk synth` is local validation, not deployment authorization. Before the
first cloud write, reviewed synthesized resources drive a least-privilege
policy and a separate explicit deployment approval.
