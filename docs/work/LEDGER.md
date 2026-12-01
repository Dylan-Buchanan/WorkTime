# Work ledger

Written by workfiles.py. Do not edit. One line per ID ever issued.
Format: `ID | title | parent | state`. State is open, closed, dropped, or rescaled.
Recover a closed or dropped file: `git show <sha>:<path>` (the part after @).

S-001 | Sync reliability | none | open
F-001 | Uploads that never stall or quietly lose edits | S-001 | open
F-002 | A Pending item count you can trust | S-001 | open
F-003 | Lists save only what changed | S-001 | open
F-004 | Auto-sync that actually runs | S-001 | open
