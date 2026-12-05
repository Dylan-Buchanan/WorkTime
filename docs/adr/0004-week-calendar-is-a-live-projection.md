# The Week calendar is a live projection, not stored reservations

The **Week calendar** recomputes every **Work block** from current state (**Tasks** and their remaining **Work periods**, Project priority, workable hours, calendar **Busy time**, **Schedule items**, and the clock) each time it renders. Nothing is saved as a reservation. Finishing early, running late, or time passing simply produces a new placement, so there is no separate reshuffle step, and no reservation records to sync or reconcile across **Surfaces**.

## Consequences

- Work blocks can't be dragged today. That is a product choice for now, not a limit of this design. A later extension could save hand-placed blocks as their own data source and treat them like calendar events: anchors that placement works around.
- Every week's placement depends on all earlier weeks, so the engine runs over the whole remaining queue even when only one week is rendered.
