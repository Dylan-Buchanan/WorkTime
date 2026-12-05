# Title: Add an optional duration to pet Schedule items

## Issue Summary

Give each pet **Schedule item** an optional duration in whole minutes (1–240): how long its **Care activity** takes. The duration is stored, synced, edited on the Schedule item form, and shown on Schedule item cards. Nothing uses it for planning yet. #264 and #265 build on it.

**Issues Required**: None

**Feature**: F-008 · **Executor**: deepseek-v4.1-flash · **Covers**: AC-1, AC-2, AC-3, AC-4

## Requirements to Complete the Issue

1. R-1: `PetScheduleItem` has `durationMinutes?: number`. `NewPetScheduleItemInput` accepts it. `createPetScheduleItem` keeps it only when it's a whole number from 1 to 240, and throws a `RangeError` otherwise, matching the factory's existing checks.
2. R-2: A new migration adds `duration_minutes integer null` to `public.pet_schedule_items`, with a check that it's null or between 1 and 240.
3. R-3: The same migration redefines the staged sync function, copied from its **latest** definition (`supabase/migrations/20261202000000_goal_cadence_edit.sql`). The `pet_schedule_items` upsert inserts and updates `duration_minutes`. Nothing else in the function changes.
4. R-4: `SupabaseDataAccess` writes `duration_minutes` and reads it back. A non-null value that isn't an integer from 1 to 240 fails the row like the other field checks. Null maps to no `durationMinutes`. `InMemoryDataAccess` and the staging store round-trip the field.
5. R-5: `PetScheduleItemForm` has an optional "Duration (min)" number input (`min=1`, `max=240`, `step=1`). Blank saves none. Invalid input blocks submit with an inline message, the same way the form handles its other invalid fields. Editing an item shows its current duration.
6. R-6: `PetScheduleDeck` cards add "· N min" after the existing timing text when a duration is set.

## Testing

- `src/lib/pets/factories.test.ts`: durations 1, 240 and none are accepted, and 0, 241, 1.5 and NaN are rejected.
- `src/lib/data/SupabaseDataAccess.test.ts`: a row with `duration_minutes` maps to `durationMinutes`, null maps to none, and an invalid value fails. The upsert payload includes `duration_minutes`.
- `src/lib/data/InMemoryDataAccess.test.ts` / `StagedDataAccess.test.ts`: the field survives a save/load round trip.
- Schedule item form and deck component tests: setting, clearing and editing a duration, and the "· N min" text.
- If Supabase is running locally, apply the migration per [supabase/README.md](../../supabase/README.md#local-setup) and sync an item with a duration.
- Run `pnpm install`, `pnpm run build`, and the touched test files.

## Context

### New Files

#### `supabase/migrations/<timestamp>_pet_schedule_duration.sql` (R-2, R-3)

```sql
alter table public.pet_schedule_items
    add column duration_minutes integer null
    constraint pet_schedule_items_duration_check check (duration_minutes is null or duration_minutes between 1 and 240);
-- then: create or replace the staged sync function from 20261202000000_goal_cadence_edit.sql,
-- adding duration_minutes to the pet_schedule_items insert column list, values ((v_row->>'duration_minutes')::integer),
-- and the on-conflict update set.
```

Current upsert block (in the latest function definition):

```sql
insert into public.pet_schedule_items(owner_id,id,activity_type,label,flexibility,priority,recurrence,is_active,created_at,updated_at)
values(v_owner,(v_row->>'id')::uuid,v_row->>'activity_type',v_row->>'label',v_row->>'flexibility',(v_row->>'priority')::integer,v_row->'recurrence',(v_row->>'is_active')::boolean,(v_row->>'created_at')::timestamptz,(v_row->>'updated_at')::timestamptz)
on conflict (owner_id,id) do update set activity_type=excluded.activity_type, ... ,updated_at=excluded.updated_at
where excluded.updated_at > public.pet_schedule_items.updated_at;
```

### Change Files

#### Types (R-1)

Code Source: `src/state/types.ts:221` (`PetScheduleItem`), `src/lib/pets/types.ts:48` (`NewPetScheduleItemInput`)
Code Change Description: Add `durationMinutes?: number`, with a comment: "How long the care activity takes, 1–240 min. Undefined = marker only."

#### Factory (R-1)

Code Source: `src/lib/pets/factories.ts:71` `createPetScheduleItem(input, now, id)`

#### Supabase mapping (R-4)

Code Source: `src/lib/data/SupabaseDataAccess.ts:220` (write) and `:552-557` (read and checks)

```ts
return { id: value.id, activity_type: value.activityType, label: value.label, flexibility: value.flexibility, priority: value.priority, recurrence: value.recurrence, is_active: value.isActive, created_at: value.createdAt, updated_at: updatedAt };
```

#### Form and deck (R-5, R-6)

Code Source: `src/components/pets/PetScheduleItemForm.tsx` (the draft state already has `windowMinutes: "0"` at line 22; add `durationMinutes: ""` alongside it and the input next to the window input around line 139), and `src/components/pets/PetScheduleDeck.tsx`.

## Notes

- Fixed-time items already have a *window* (`startMinutes`–`endMinutes`). A duration is different: the time the activity takes inside that window.
