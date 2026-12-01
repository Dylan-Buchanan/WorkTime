# Store fractional Work period credit at full precision, and compare legacy rows at the old precision

`public.tasks.completed_pomodoros` and `public.pomodoro_logs.duration_minutes` were Postgres `real` (single precision), while the app credits fractional **Work periods** in double precision. A value like `0.1 + 0.2` came back from the server as `0.3`, so the record no longer matched its **Last-synced copy** and showed up as a phantom **Pending item** or blocked sync entirely (issue #231). We migrate both columns, and every `::real` cast in the sync RPCs, to `double precision`, so new values round-trip exactly. When comparing these fields we also treat two numbers as equal if they match at single precision (`Math.fround`), because rows already stored rounded are not rewritten.

## Considered Options

- **Normalize client-side only** (round to single precision before saving or comparing): no migration, but it builds the database's precision loss into the timer engine permanently.
- **Migrate only**: rows already stored rounded would keep showing up as differences until they were edited again.

## Consequences

The single-precision comparison applies only to these named numeric fields, never as a general rule, so a real edit to any other value can't be hidden by a looser comparison.
