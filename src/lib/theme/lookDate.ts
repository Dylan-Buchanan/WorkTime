/** Local calendar date, month 1 to 12. */
export interface LocalDay {
    year: number;
    month: number;
    day: number;
}

export function localDay(date: Date): LocalDay {
    return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
}

let lookDay = localDay(new Date());
let held = false;

export function checkLookDay(): void {
    if (!held) refreshLookDay();
}

export function setLookDayHeld(next: boolean): void {
    held = next;
    checkLookDay();
}

const listeners = new Set<() => void>();

/** The date the look uses. It keeps its identity until the date changes. */
export function getLookDay(): LocalDay {
    return lookDay;
}

/** Moves the look to today's date. */
export function refreshLookDay(): void {
    const today = localDay(new Date());
    if (today.year === lookDay.year && today.month === lookDay.month && today.day === lookDay.day) return;
    lookDay = today;
    listeners.forEach((listener) => listener());
}

export function subscribeToLookDay(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}
