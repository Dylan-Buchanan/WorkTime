/**
 * Local-date week helpers for the Google Calendar cache and its range reads.
 *
 * A week starts on its local Monday 00:00 and is identified by the local-date
 * key `YYYY-MM-DD` of that Monday. Nothing here uses UTC, so a Surface in any
 * timezone maps an event to the day the user sees it on.
 */

/** The local Monday 00:00 that starts the week containing `date`. */
export function startOfWeek(date: Date): Date {
    const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const weekday = monday.getDay();
    monday.setDate(monday.getDate() - (weekday === 0 ? 6 : weekday - 1));
    monday.setHours(0, 0, 0, 0);
    return monday;
}

/** The local-date key `YYYY-MM-DD` for `date`. */
export function dateKey(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The `YYYY-MM-DD` key of the local Monday that starts the week containing `date`. */
export function weekStartKey(date: Date = new Date()): string {
    return dateKey(startOfWeek(date));
}

/** The local Monday 00:00 for a `YYYY-MM-DD` week start key. */
export function weekStartDate(key: string): Date {
    const [year, month, day] = key.split("-").map((part) => Number(part));
    return new Date(year, month - 1, day, 0, 0, 0, 0);
}

/** The local Monday 00:00 that starts the week after `key`. */
export function nextWeekStart(key: string): Date {
    const next = weekStartDate(key);
    next.setDate(next.getDate() + 7);
    return next;
}
