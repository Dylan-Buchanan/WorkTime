# A Staged change with no Edit time keeps the local value and takes the sync time

Sometimes a record was created or changed on this **Surface** but has no **Edit time**, or has one that can't be read. Sync used to refuse to send anything when that happened (issue #231). An unreadable **Edit time** on the server's copy is different: that record is skipped and reported, and the rest of the sync goes ahead. We chose instead to treat the local value as a **Staged change**, give it the sync's own time as its **Edit time**, and send it, so it wins against the server. If this device's clock is behind, the **Edit time** becomes one microsecond after the **Last-synced copy**'s instead, so the server never rejects it as older. Since F-002 (#245), Edit times are canonical UTC with 6 fractional digits, so the recovered Edit time is one microsecond later. The alternative was to adopt the server's value and drop the local one. That would end the stalls, but it breaks the app's rule that sync never loses local work. A difference that is only a precision artifact (ADR-0001) is treated as unchanged rather than sent.

## Consequences

A stale local value with no **Edit time** can overwrite a newer edit from another **Surface**. We accept that risk because these rows come from sync's own bookkeeping errors, not from user edits, and the fixes in segment S-001 remove the known ways they arise.
