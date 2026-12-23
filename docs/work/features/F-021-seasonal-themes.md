---
id: F-021
title: Seasonal themes
scale: feature
parent: S-004
depends_on: [F-020]
status: draft
executor: gemini-4-neon-medium
adrs: []
---

# F-021 Seasonal themes

## How It Works

A **Seasonal theme** replaces the user's **Palette** with its own colours while it shows. Each has a light and a dark version. The user chooses how it works:

- **Off** (default): the **Palette** always shows.
- **Automatic**: the date decides, using the user's local date.
- **Pick one**: the chosen **Seasonal theme** stays until the user changes it, whatever the date.

| Seasonal theme | Kind | Dates (inclusive) |
| -------------- | ---- | ----------------- |
| Winter | **Season** | Dec 1 to the last day of February |
| Spring | **Season** | Mar 1 to May 31 |
| Summer | **Season** | Jun 1 to Aug 31 |
| Fall | **Season** | Sep 1 to Nov 30 |
| Valentine's Day | **Occasion** | Feb 8 to 14 |
| Halloween | **Occasion** | Oct 15 to 31 |
| Thanksgiving | **Occasion** | Monday to Sunday of the week holding the fourth Thursday of November |
| Christmas | **Occasion** | Dec 1 to 26 |

In Automatic each of the eight has a switch, all on at first. An **Occasion** covers the **Season** around it. When an **Occasion** is off, that **Season** shows. When a **Season** is off, the user's **Palette** shows. When Thanksgiving week reaches Dec 1, Christmas wins from that day; if Christmas is off, Thanksgiving finishes its week.

## User Flows

**Turning it on.** On Dec 28 the user chooses Automatic. The app turns to Winter at once and eight switches appear.

**Skipping an Occasion.** The user turns Valentine's Day off. From Feb 8 to 14 they keep seeing Winter.

**A new Seasonal theme starts.** The user opens the app on Oct 16. It is in Halloween colours, and a message says "Halloween is here until Oct 31" with **Hide**. Later launches do not repeat it.

**Hiding and bringing it back.** The user presses **Hide**. Fall shows, and a message says "Halloween is hidden. Turn it back on in Settings › Appearance." with **Undo**. Weeks or years later the switch is still there to turn it on again.

**Midnight during a Work period.** A **Work period** runs from 11:50 PM on Oct 14. Halloween waits until it ends, then the colours fade in.

**Choosing a Palette in Winter.** Winter is showing and the user clicks Ocean. The app stays in Winter, and a note under the swatches says "Saved. Winter is showing instead of Ocean." The user presses **Use Ocean now** and the app turns to Ocean.

**A favourite.** The user chooses Pick one and Fall. It is Fall all year, with no messages.

## Acceptance Criteria

Which one shows:

- AC-1: On every day of any year, Automatic shows the **Seasonal theme** from the table, including Feb 29 and years when Thanksgiving week reaches Dec 1.
- AC-2: Each switch works as described above. With an **Occasion** and its **Season** both off, the **Palette** shows. With all eight off, the **Palette** always shows.
- AC-3: Changing the mode never resets the switches, the picked **Seasonal theme**, or the **Palette**.
- AC-4: Pick one starts on the **Seasonal theme** that today's date gives, ignoring switches, until the user has picked one.

When it changes:

- AC-5: A choice made in Settings applies at once, even during a **Work period**, and uses today's date.
- AC-6: A date change waits while a **Work period** is running, and happens when it ends for any reason. A paused **Work period** or a break does not hold it.
- AC-7: A date change while the app is open fades over about one second. It is instant when the device asks for reduced motion.
- AC-8: Launching the app shows the right look from first paint, with no fade, even if a **Work period** is running.
- AC-9: A computer that wakes after the date changed catches up without a reload.

Messages, in Automatic only:

- AC-10: A **Seasonal theme** is announced once each time its dates come round, the first time it shows. If the app was closed on the first day, the message comes at the next launch.
- AC-11: A **Season** that began before an **Occasion** is not announced when it returns, even if the app was closed when it began. Fall gets no message on Nov 1. Winter begins with Christmas, so it is announced on Dec 27.
- AC-12: Turning on Automatic, or turning on a switch, never causes a message for what then shows.
- AC-13: With several tabs open, the message appears in one of them. It never appears on the sign-in pages.
- AC-14: The message names the last day the **Seasonal theme** will show, given the switches. **Hide** turns off that **Seasonal theme**'s switch. **Undo** turns it back on. The switch in Settings always can.

Choosing a **Palette** while a **Seasonal theme** shows, in Automatic or Pick one:

- AC-15: The choice is saved, the **Seasonal theme** stays, and the note names both, with **Use [Palette] now**.
- AC-16: **Use [Palette] now** sets Seasonal themes to Off and shows the **Palette** at once. The switches and the picked **Seasonal theme** are kept for next time.
- AC-17: The note goes away when its **Palette** starts to show or Settings closes. No note appears when the **Palette** is already showing.

General:

- AC-18: F-020 AC-3 to AC-11 also hold for every **Seasonal theme**: full recolouring, first paint, one **Surface**, open tabs, safe fallback, fixed colours, work and break, status colours, and contrast.

## UI and Behavior Details

- Below **Your palette**, a **Seasonal themes** control offers Off, Automatic, and Pick one.
- Automatic reveals eight switches in calendar order from Winter, each with its dates. The one showing now is marked "Showing now".
- Pick one reveals eight tiles in the same style as the **Palette** swatches.
- Messages use the app's existing toast.
- Wording for a **Season** is the same: "Spring is here until May 31".

## Out of Scope

- Artwork (F-022) and motion (F-023).
- More **Occasions**, custom dates, and regions.
- Choosing a **Palette** for each **Season**.

## Decisions

- **A Seasonal theme is a complete look**, so autumn colours never sit on an ocean-blue **Palette**.
- **Main accents:** Halloween is purple, with orange kept for its **Scene**. Fall is russet. Breaks are sky blue in Spring and Christmas and green in the rest.
- **Never change the look in the middle of focus.** Only the user's own choice may.
- **Hiding is never final.** It only turns a switch off.
- **Use the Palette now, not later.** The four **Seasons** cover the year, so in Automatic a **Palette** may never return by itself. **Hide** belongs only to the message that announces a **Seasonal theme**, because hiding one often reveals another.

## Issues

| Order | Issue | Depends on | Parallel / Sequential |
| ----- | ----- | ---------- | --------------------- |
| 1 | issue-309 | - | - |
| 2 | issue-310 | - | Parallel |
| 3 | issue-311 | issue-309, issue-310 | Sequential |
| 4 | issue-312 | issue-309 | Parallel |

## Dependency Check

Needs the colour sets, stored choice, and picker from F-020. issue-309 and issue-310 are independent. No cycles.

## Open Questions

- None
