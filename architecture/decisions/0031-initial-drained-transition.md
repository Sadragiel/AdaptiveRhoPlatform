# ADR0031: atomic initial drained-epoch transition

2026-09-12. Implemented locally; no cloud handler or deployment.

EpochTransition.activateAbortedInitial consumes a persisted pending decision and
reads EpochDrain inventory itself. It accepts no caller-supplied starts, slots,
zero-active or terminal flags. The existing activation reducer enforces deadline,
immutable campaign bounds and remaining initial-partition start capacity.

One DynamoDB transaction checks journal revision/hash, root drain identity,
uncancelled/zero-active state, exact cumulative starts, envelope reservation and
deadline, and each observed STOPPED slot's token/task/envelope. It then writes:

- immutable INITIAL_TRANSITION with version14B.initial-transition.1, canonical
  activated history and outcome ABORTED_DRAIN;
- target experiment-to-root mapping, insert-only;
- epoch_current pointer on the original root, only if absent.

No budget/start/active/global counter is changed and no new ADMISSION is made.
The old drain marker remains, so old reservation code cannot resume. Late
reservation requests fail the marker condition; a changed root or slot aborts
the transition transaction without a partially written target.

The original decision-store version1 stays immutable and pending as historical
source. The activated history is in the transition record, not silently merged
into the old store format. inspect reconstructs it from the source history and
checks the root pointer and target mapping. Uncertain commit requires inspect;
repeat transition writes fail. This API supports ONE initial transition only.
Future target scheduling must resolve the transition history and continue a
versioned journal, not use the old source store as if it were current.

ABORTED_DRAIN means the old epoch was closed for a controller-directed change;
it does not assert all logical partitions completed or a solution was found.
Existing result artifacts remain untouched. A successful-result closure route
requires verified result references/outcome conditions and is not implemented by
this API. STOPPED records rely on the trusted reconciler; hashes are integrity
checks, not signatures protecting against arbitrary privileged DB writers.

No target launch is enabled: root drain stays installed and existing launcher,
worker, callback and result routing do not resolve target epochs. Those must be
integrated and verified before cloud deployment. Guard/writer compatibility and
separate live-run approval from ADR0030 still apply. No claim of live ECS closure.
