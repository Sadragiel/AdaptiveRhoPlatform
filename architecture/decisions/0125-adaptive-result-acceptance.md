# ADR0125: stopped, fenced adaptive result acceptance and complete attempt history

2026-09-16. Local integration only. No AWS changes or launch authority.

The fixed-two scientific-v2 aggregate is not reused or relabelled. The adaptive
collector accepts one immutable result at a time against the actual C# session,
its dispatch, attached task, current plan and highest partition fence. A stopped
task with unresolved outcome is required before scientific acceptance. A failed,
superseded or closed-epoch attempt cannot later become a winner. Exit zero alone
is not sufficient. Receipts and all prior failed attempts remain immutable.

Use the existing provenance/counter verifier, followed by an independent Python
equation check using the already reviewed pure arithmetic, not the C# solver or
the worker's verified flag. Initially this validator explicitly supports only
short Weierstrass prime groups with p,q <=4096. It rejects other regimes, rather
than implying large-field/Edwards/pilot support. Dataset split is preserved;
training correctness fixtures are not promoted to held-out evidence. An honest
no-solution result can be a successfully completed computation, but its receipt
has equationVerified=false and discreteLog=null. No-solution is not a proof that
the logarithm does not exist, and is not a reason to omit that attempt.

The trusted host supplies immutable result locator/version/hash and independently
acknowledged final observation. These are not worker-authorized request fields.
Persist the content-addressed acceptance receipt insert-only BEFORE applying the
existing C# result command via CAS. On ambiguous write, reread and compare exact
bytes; do not blindly repeat a mutation. An orphan receipt is not acceptance:
only a matching session Results reference counts. On duplicate collection,
revalidate inputs and reconcile the same receipt, without creating a new attempt,
refund, capacity delta or extra controller event.

Terminal reporting retains every epoch, failed attempt, fence and reservation.
Only the authoritative session reducer closes epochs. A report requires all
attempts stopped/resolved and all epochs explicitly closed. Completed partitions
mean validated execution, not necessarily recovered logarithms. The report keeps
equation proof separate, including no-solution outcomes. It makes no speedup,
optimal-concurrency or independent whole-campaign budget claim.

This adds no public API, AWS IAM, grant writer or live task authentication. The
future cloud adapter must authenticate bootstrap/progress/result publication,
provide authoritative ECS STOPPED observations, separate worker inbox keys from
GRANT/SESSION/capacity, and use version-pinned object reads. Those remain gates
before the single grouped cloud proposal; local fixtures are labelled as such.
