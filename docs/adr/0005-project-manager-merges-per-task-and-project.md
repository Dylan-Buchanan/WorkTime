# Project Manager changes merge per Task and Project

The **Project Manager** used to be one value stored as a single JSON document: whichever **Surface**'s copy carried the later **Edit time** won whole, so a Surface that had been away could replace every **Project** and **Task** in the account with its older snapshot running under a fresh stamp. Each Project and Task is now its own synced record with its own Edit time and its own deletion, merged per item like the other lists. The `{projects, tasks, meta}` shape survives only in memory, where the UI already reads it: it is no longer the storage unit and no longer the unit of conflict. An item the returning Surface has never seen is added, never removed; an item both Surfaces hold stays one item; a deletion is carried per item, so a Surface that never saw it cannot restore it. Values sync derives from **Work periods** write only the Tasks whose values changed, so a Surface that changed nothing does not become a writer.

## Consequences

- Field-level merge inside one Project Manager Task is still impossible: it carries a single Edit time and wins or yields as a whole. Timer Task rows keep their field-level merge.
- Existing accounts need a one-time data migration that turns each stored document into records, including a deletion record for anything already deleted. It must be idempotent and leave the document readable until the records are verified.
- A Project or Task is one **Pending item**, so a bulk reorder counts each moved item rather than the board as one. That matches how timer Tasks already count.
- A Project deleted on one Surface stays deleted and its Tasks become unassigned; the merge must not resurrect the Project by finding a Task that still points at it.
- **Settings** and **Timer** state stay whole-value last-write-wins. Only Project Manager changes.
- The account must enforce the same per-item outcome, not just the client, or two Surfaces syncing at once can still whole-document overwrite each other.
