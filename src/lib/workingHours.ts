/**
 * Working hours: the span from Start of day to End of day in which Work
 * periods, Busy time and reminders are planned. An End of day of "00:00" means
 * midnight at the end of the day, so the window must end after it starts.
 */

const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const MINUTES_PER_DAY = 24 * 60;

/**
 * The one default Working hours window (D3). Pet and Week placement both fall
 * back to this window when stored Working hours are invalid: not HH:MM, or an
 * End of day that does not come after the Start of day.
 */
export const DEFAULT_WORKING_HOURS = { startOfDay: "09:00", endOfDay: "17:00" } as const;

function minutesOf(time: string): number {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
}

function endMinutesOf(endOfDay: string): number {
    return endOfDay === "00:00" ? MINUTES_PER_DAY : minutesOf(endOfDay);
}

/** True when both times are HH:MM and the end is after the start ("00:00" ends at 24:00). */
export function isValidWorkingHours(startOfDay: string, endOfDay: string): boolean {
    if (typeof startOfDay !== "string" || typeof endOfDay !== "string") return false;
    if (!TIME_PATTERN.test(startOfDay) || !TIME_PATTERN.test(endOfDay)) return false;
    return endMinutesOf(endOfDay) > minutesOf(startOfDay);
}

function wallClockMs(dayStart: Date, time: string): number {
    const [hours, minutes] = time.split(":").map(Number);
    const moment = new Date(dayStart);
    moment.setHours(hours, minutes, 0, 0);
    return moment.getTime();
}

/**
 * The Working hours of the local day containing `day`, in epoch ms. An End of
 * day of "00:00" is the next local midnight, found with local date arithmetic
 * so DST days keep their real length. Invalid or unparseable Working hours use
 * the fallback window.
 */
export function resolveWorkingWindow(
    day: Date,
    startOfDay: string,
    endOfDay: string,
    fallback: { startOfDay: string; endOfDay: string },
): { start: number; end: number } {
    const valid = isValidWorkingHours(startOfDay, endOfDay);
    const start = valid ? startOfDay : fallback.startOfDay;
    const end = valid ? endOfDay : fallback.endOfDay;

    const dayStart = new Date(day);
    dayStart.setHours(0, 0, 0, 0);
    if (end !== "00:00") return { start: wallClockMs(dayStart, start), end: wallClockMs(dayStart, end) };

    const nextMidnight = new Date(dayStart);
    nextMidnight.setDate(nextMidnight.getDate() + 1);
    nextMidnight.setHours(0, 0, 0, 0);
    return { start: wallClockMs(dayStart, start), end: nextMidnight.getTime() };
}
