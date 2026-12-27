import { describe, expect, it } from "vitest";
import type { TimerKind } from "../../state/types";
import { makeActiveTimer } from "../../test/mockTauri";
import { STILL, motionLevel, type MotionLevel, type MotionSetting } from "./motionLevel";

const work = { speed: 18, amount: 19 };
const lively = { speed: 72, amount: 78 };
const between = { speed: 48, amount: 55 };

const timerOf = (kind: TimerKind, paused = false) =>
    makeActiveTimer({ kind, paused, paused_remaining_secs: paused ? 60 : 0 });

describe("motionLevel", () => {
    it("is still at zero", () => expect(STILL).toEqual({ speed: 0, amount: 0 }));

    it.each<[string, ReturnType<typeof timerOf> | null, number, Record<MotionSetting, MotionLevel>]>([
        ["a running Work period", timerOf("Work"), 60_000, { on: work, breaks: STILL, off: STILL }],
        ["a running Short break", timerOf("ShortBreak"), 60_000, { on: lively, breaks: lively, off: STILL }],
        ["a running Long break", timerOf("LongBreak"), 60_000, { on: lively, breaks: lively, off: STILL }],
        ["a paused Work period", timerOf("Work", true), 60_000, { on: between, breaks: STILL, off: STILL }],
        ["a paused Short break", timerOf("ShortBreak", true), 60_000, { on: between, breaks: STILL, off: STILL }],
        ["a paused Long break", timerOf("LongBreak", true), 60_000, { on: between, breaks: STILL, off: STILL }],
        ["a Work period with no time left", timerOf("Work"), 0, { on: between, breaks: STILL, off: STILL }],
        ["a Short break with no time left", timerOf("ShortBreak"), 0, { on: between, breaks: STILL, off: STILL }],
        ["no timer", null, 0, { on: between, breaks: STILL, off: STILL }],
    ])("follows the setting for %s", (_, timer, remainingMs, levels) => {
        for (const setting of ["on", "breaks", "off"] as const) {
            expect(motionLevel(setting, timer, remainingMs)).toEqual(levels[setting]);
        }
    });
});
