# Title: Change the Seasonal theme while the app is open and announce it

## Issue Summary

When the date changes while WorkTime is open, move to the new **Seasonal theme** without interrupting a **Work period**. Announce each one once, with a way to hide it.

**Issues Required**: #309

**Feature**: F-021 · **Executor**: gpt-6.3-astra · **Covers**: AC-6, AC-7, AC-9, AC-10, AC-11, AC-12, AC-13, AC-14

## Requirements to Complete the Issue

Changing the date:

1. R-1: While the app is open, the look date moves to today within a minute of midnight, and as soon as a hidden or sleeping window becomes visible again.
2. R-2: The look date does not move while a Work period is running: `timer.kind === "Work"`, not paused, with time left. It moves as soon as that stops being true. Breaks, a paused timer, and no timer do not hold it.
3. R-3: A change of look caused by the date fades over one second. A change the user makes, and the first look after launch, do not fade. With reduced motion there is no fade.
4. R-4: The sign-in pages follow R-1 with nothing to hold them.

Announcing, in Automatic only:

5. R-5: When a Seasonal theme shows whose run has not been announced, show a toast: "Halloween is here until Oct 31", with the action "Hide".
6. R-6: The date is the last day it will show in that run. It is the end of the run, except that Thanksgiving ends on Nov 30 when Christmas is on and its week reaches Dec 1.
7. R-7: Whenever an **Occasion** shows, its **Season** counts as announced if the Season's run started before the Occasion's run. Fall is silent on Nov 1 and Winter on Feb 15. Winter is announced on Dec 27, because its run starts with Christmas.
8. R-8: Any change to the seasonal choice, in this tab or another, marks what then shows as announced, without a toast.
9. R-9: Only a visible tab announces. It stores the mark before it shows the toast, so other tabs stay silent.
10. R-10: "Hide" turns that switch off and shows "Halloween is hidden. Turn it back on in Settings › Appearance.", with the action "Undo". "Undo" turns the switch on.
11. R-11: Marks are stored on this **Surface**. If storage is blocked, a toast may repeat on the next launch but not in the same one.

## Testing

`src/lib/theme/seasonalAnnouncements.test.ts`, for the pure function:

- Automatic since August, app opened every day of 2026: exactly one announcement each for Fall, Halloween, Thanksgiving, and Christmas, then Winter on Dec 27, on the right days.
- App closed from Aug 20 to Oct 20: Halloween is announced on Oct 20, and nothing on Nov 1.
- Winter announced on Dec 27 is not announced again on Jan 1 or Feb 15.
- With Christmas off, Winter is announced on Dec 1.
- In 2030 Thanksgiving says "until Nov 30", and "until Dec 1" with Christmas off.

`src/components/SeasonalThemeController.test.tsx`, with fake timers:

- Work period running across midnight on Oct 14: the look stays Fall, then becomes Halloween when the Work period ends, is stopped, or is paused.
- A break running across midnight does not hold the change.
- The user turns on Automatic during a Work period after midnight: today's look shows at once, with no toast.
- Hide, then Undo.
- A hidden document does not announce, and announces when it becomes visible.
- With reduced motion, the fade class is never added.

Run `pnpm install`, `pnpm run build`, and `pnpm vitest run src/lib/theme src/components src/hooks src/App.test.tsx`.

## Context

### New Files

#### `src/lib/theme/seasonalAnnouncements.ts` (R-5 to R-8, R-11)

```ts
/** For each Seasonal theme, the start of the last run announced: "2026-10-15". */
export type AnnouncedRuns = Partial<Record<SeasonalThemeId, string>>;
export const announcedPreference: SurfacePreference<AnnouncedRuns>; // worktime:seasonal-announced:v1

export function announcementFor(choice: SeasonalChoice, day: LocalDay, announced: AnnouncedRuns): {
    announce: { id: SeasonalThemeId; until: LocalDay } | null;
    announced: AnnouncedRuns; // marks after showing, including the Season under an Occasion
}
```

#### `src/components/SeasonalThemeController.tsx`

Renders nothing. Mount it in `AuthenticatedShell` next to `StateSyncBridge`, inside `ToastProvider` and `AppStateProvider`. It holds the look date from the timer and shows the toasts.

### Remove Files

None.

### Change Files

#### Look date (R-1, R-2, R-4)

Code Source: `src/lib/theme/lookDate.ts`, `src/hooks/useLook.ts`
Code Change Description: Add `setLookDayHeld(held: boolean)`. While held, the minute check does nothing. Releasing it checks at once. A user's choice still refreshes the date. Release it when the controller unmounts, so signing out cannot leave it held. Drive the check with `useMinuteTick` in `useLook`, which already catches up when the page becomes visible.

#### Fade (R-3)

Code Source: `src/hooks/useLook.ts`, `src/index.css`
Code Change Description: Add the class `look-fading` to `<html>` just before the attribute changes, and remove it after one second.

```css
.look-fading, .look-fading *, .look-fading *::before, .look-fading *::after {
    transition: background-color 1s ease, border-color 1s ease, color 1s ease, fill 1s ease, stroke 1s ease !important;
}
```

#### Toasts (R-5, R-10)

Code Source: `src/state/ToastContext.tsx` (`useToast().showToast`)
Code Change Description: No change needed. Pass `action` and the neutral tone. Use a duration of 12 seconds for both messages.

#### Docs

Add the key to the Local storage table in `docs/architecture.md`, and a short "Seasonal themes" part to `docs/THEME.md`: the held date, the announcement rules, and the repeated rules in `index.html`.

## Notes

- `useAppState()` gives `state.timer`, `isPaused`, and `remainingMs()`, and re-renders on `tick`.
