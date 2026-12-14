# Project Manager changes merge per Task and Project

The **Project Manager** document used to be one value: whichever Surface's copy carried the later **Edit time** won whole, so a Surface that had been away could replace every **Project** and **Task** in the account with its older snapshot running under a fresh stamp. Every **Project** and every **Task** inside the document now merges on its own **Edit time** instead. The document keeps its current form on the wire and in storage, but it is transport, not the unit of conflict: an item the returning Surface has never seen is added, never removed, and an item both Surfaces hold stays one item. A merge never deletes; deletion only happens through an explicit delete. Values sync derives from **Work periods** write only the Tasks whole values changed, so a Surface that changed nothing does not become a writer.

## Consequences

- Field-level merge inside one Project Manager Task is not possible without a schema change: a Project Manager Task carries a single Edit time, so it wins or yields as a whole. The timer Task rows keep their field-level merge.
- An item deleted on one Surface and edited on another now resolves per item rather than per document. The newer action still wins, but it no longer drags the rest of the board with it.
- A Project deleted on one Surface stays deleted and its Tasks become unassigned; the merge must not resurrect the Project by finding a Task that points at it.
- **Settings** and **Timer** state stay whole-value last-write-wins. Only the Project Manager document changes.
- The account must enforce the same per-item outcome, not just the client, or two Surfaces syncing at once can still whole-document overwrite each other.
