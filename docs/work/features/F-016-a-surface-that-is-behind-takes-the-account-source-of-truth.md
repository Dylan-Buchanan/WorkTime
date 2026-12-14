---
id: F-016
title: A Surface that is behind takes the account source of truth
scale: feature
parent: S-003
depends_on: [F-014]
status: ready
executor: opus-5.5
adrs: []
---

# F-016 A Surface that is behind takes the account source of truth

GitHub issue: #277.

## How It Works

The account records when it last changed. A **Surface** records when it last pulled — including after its own push, so a Surface that was the last writer is never wrong about being current.

On opening, a Surface compares the two and says plainly whether it is behind. A Surface that is behind is read-only for synced data until its pull finishes: a spinner names what is happening, and no edit to synced data can be made in the meantime. When the pull lands, editing unlocks.

Anything the Surface had staged that the account already held a later value for is then folded in per item by F-014. A notice names how many of the Surface's changes were already superseded and offers one action: **Take the account source of truth** — discard every **Staged change** on this Surface, pull fresh, done. For the rare change worth keeping, the notice opens a review of each superseded item where the choice is the account's value or this Surface's.

The notice is the entry point, never a prompt: nothing waits on an answer, and nothing is discarded without the press.

## User Flows

**Opening a phone that has been away.** The sync bar says "This Surface is 6 days behind". Editing is unavailable while a spinner says "Updating to the account source of truth…". The pull lands, editing unlocks, and the bar reads "4 of your changes were replaced by newer account changes" with **Take the account source of truth**. One press discards every staged change, pulls fresh, and the bar returns to the ordinary synced state. No typed confirmation.

**Opening the Surface you use every day.** The ordinary startup sync runs. Nothing is behind, no notice appears, and editing is available as soon as hydration finishes.

**The phone was the last writer.** It synced last night and the desktop has not opened since. It opens current, not behind, and its own staged changes are the ones to push.

**Keeping one change.** The notice opens the review. One item is set to "Keep mine"; the rest stay superseded and are discarded. The kept item syncs with an Edit time later than the account's, so it wins by the ordinary rule.

**The pull fails.** The Surface cannot reach the account, so editing unlocks with a warning that it may be behind. It is not locked out of the app for lack of signal.

**Nothing was superseded.** A behind Surface whose staged changes the account never contradicted unlocks after the pull and sees no notice; its changes sync normally.

## Acceptance Criteria

- AC-1: The account records the moment it last changed, and every Surface records the moment it last pulled, including after its own push.
- AC-2: A Surface that is behind shows that it is behind on open, before any synced-data edit can be made.
- AC-3: A Surface that was the last writer is never shown as behind.
- AC-4: While a behind Surface pulls, editing synced data is unavailable and a spinner says what is happening.
- AC-5: Editing unlocks when the pull succeeds.
- AC-6: A pull that fails unlocks editing and says the Surface may be behind, instead of leaving the app locked.
- AC-7: A Surface that takes the account source of truth discards every Staged change on that Surface and pulls fresh, in one action, with no typed confirmation.
- AC-8: Taking the account source of truth never restores a **Last-synced copy** in place of the account's current data.
- AC-9: Superseded Staged changes are counted and named in a notice once the pull lands; a Surface with none sees no notice.
- AC-10: The notice opens a per-item review where each superseded item takes the account's value or keeps the Surface's; kept items sync with an Edit time later than the account's.
- AC-11: No Staged change is discarded without Take or an explicit per-item choice.
- AC-12: The Surface-local preferences (appearance, sound, resume note, panel state, calendar cache) are never locked, discarded, or counted.
- AC-13: **Delete Changes** is gone; Take the account source of truth is the only discard action, and no typed confirmation remains.
- AC-14: The UI uses "behind", "account source of truth", and "staged change"; never "stale", "out of date", "conflict", or "merge conflict".

## UI and Behavior Details

- **Where it lives:** the sync bar (the existing Sync data / Pending item area), not a modal on app load. The behind state is the status line; the notice appears there when the pull lands.
- **Behind state:** "This Surface is 6 days behind". Relative time, one line. The Sync data button is replaced by the spinner while the pull runs.
- **Spinner:** "Updating to the account source of truth…" with the ordinary indeterminate indicator. No percentage, no cancel: the pull is short and cancelling would leave the Surface behind.
- **Notice:** amber, one line ("4 of your changes were replaced by newer account changes"), with **Take the account source of truth** as the primary action and **Review** as the secondary. Dismissing the notice keeps the current state; it does not restore anything.
- **Review:** a list of superseded items, each showing what the Surface had and what the account has, with **Keep mine** and **Use the account's**. The default is the account's.
- **Wording:** the take action is always the full phrase "Take the account source of truth" in destructive-looking primary styling; the confirmation is the press itself.

## Out of Scope

- Blocking editing when the Surface is offline. Being behind cannot be known without the account, so an offline Surface is not declared behind.
- A prompt, modal, or blocking question on app open.
- Choosing per field inside one record; a superseded item is kept or taken whole.
- Notifications, emails, or tray reminders.
- Changing what "behind" means for a Surface that has never synced: the first sync initializes, it does not take.
- Keeping **Delete Changes** as a second discard action.

## Decisions

- **One account marker, one Surface clock.** "Behind" is the account's last change being later than this Surface's last pull; the Surface's own push advances the pull, so being the last writer is never behind.
- **The lock is only for being behind.** Ordinary Auto-sync on a current Surface never locks, because being offline is not being behind — it cannot be known. A pull that fails unlocks with a "may be behind" warning rather than leaving the app unusable.
- **The notice is the entry point, not a prompt.** Nothing blocks on the user's answer.
- **Take from the account is safe, so it needs no typed confirmation.** The account is the copy the user can always return to; the dangerous direction was pushing the Surface's copy.
- **Delete Changes is removed, not hidden.** It restored a **Last-synced copy** that could itself be behind; Take the account source of truth is the only discard, so the two cannot be confused.

## Issues

| Order | Issue     | Depends on | Parallel / Sequential |
| ----- | --------- | ---------- | --------------------- |
| 1     | issue-296 | -          | -                     |
| 2     | issue-297 | issue-296  | Sequential            |

## Dependency Check

Depends on F-014 so that "superseded" means a per-item outcome rather than a whole document. Its own two issues are sequential: the marker, lock and notice first; take and the keep review second. Sits alongside F-015 with no dependency either way. No cycles. `workfiles.py check` passes.

## Open Questions

- None
