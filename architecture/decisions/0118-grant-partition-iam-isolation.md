# 0118: isolate grant authority from result writers

2026-09-14, local only. Previously VALIDATOR_GRANT shared the campaign partition
with writable results. IAM LeadingKeys isolates partition keys, not individual
sort-key records. Local funding, loader, validator claim, caller and recipient
now consistently use SCIENTIFIC_VALIDATOR_GRANT#<campaign>/VALIDATOR_GRANT.
No fallback or migration of cloud records is implemented or authorized.

The offline finalizer policy allows GetItem/ConditionCheckItem on this partition
and explicitly denies its item writes. Result/receipt writes stay on the exact
campaign partition. No launch, IAM, delete or artifact-write authority is added.
SendTaskSuccess uses Resource '*' and must be explicitly reviewed at deployment;
application callback binding is not a replacement for IAM review.

Official reference: https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/specifying-conditions.html

Build,51 finalizer/validator tests and one policy test passed locally. Existing
DynamoDB Local integration script uses shared new code but has NOT been rerun
after this key change; the previous real-transaction result predates migration.
Live inventory must establish grant absence or require an explicit migration
decision before cloud activation. No silent reuse/recreation of a consumed grant.

AWS Access Analyzer ValidatePolicy called with in-memory preview identifiers,
not a deployable campaign/version. It returned AccessDenied for
access-analyzer:ValidatePolicy. All AWS calls stopped. No policy attached or
resource modified. Local assertions are not proof of AWS policy validity.
