/**
 * One timestamp format for sync: UTC, ending in `Z`, exactly 6 fractional
 * digits (microseconds, matching Postgres `timestamptz` precision). Two strings
 * for the same moment are identical, and canonical strings sort in time order.
 *
 * Ordering always goes through `compareTimestamps`, never `Date.parse` or a
 * millisecond number: milliseconds drop microseconds and turn distinct moments
 * into ties. `compareTimestamps` canonicalizes its inputs first, so a legacy
 * `+00:00` or 3-digit string still orders correctly before the staging upgrade
 * has run.
 */

/** Raised when a value is not a readable ISO-8601 timestamp. */
export class InvalidTimestampError extends Error {
    constructor(value: string) {
        super(`Invalid timestamp "${value}" cannot be canonicalized`);
        this.name = "InvalidTimestampError";
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

/**
 * `YYYY-MM-DDTHH:MM:SS` followed by an optional 1-9 digit fraction and a `Z`
 * or numeric offset. Calendar-validity is checked after parsing the parts.
 */
const TIMESTAMP_PATTERN =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?([Zz]|[+-]\d{2}:?\d{2})$/;

interface TimestampParts {
    /** Milliseconds at the start of the whole second, already in UTC. */
    secondsMs: number;
    /** Microseconds within the second, 0-999999. */
    micro: number;
}

function zoneOffsetMs(zone: string): number {
    if (zone === "Z" || zone === "z") return 0;
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    const hours = Number(digits.slice(0, 2));
    const minutes = Number(digits.slice(2, 4));
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours > 23 || minutes > 59) {
        throw new InvalidTimestampError(zone);
    }
    return sign * (hours * 60 + minutes) * 60_000;
}

function parseParts(value: string): TimestampParts {
    const match = TIMESTAMP_PATTERN.exec(value.trim());
    if (!match) throw new InvalidTimestampError(value);
    const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction, zone] = match;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = Number(secondText);

    // `Date.UTC` maps years 0-99 to 1900+, so anchor an arbitrary instant and
    // set the fields explicitly. The round-trip check rejects rolled-over
    // values such as 2026-02-30 or 24:00:00.
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, 0);
    if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day ||
        date.getUTCHours() !== hour ||
        date.getUTCMinutes() !== minute ||
        date.getUTCSeconds() !== second
    ) {
        throw new InvalidTimestampError(value);
    }

    const micro = fraction === undefined ? 0 : Number(fraction.padEnd(6, "0").slice(0, 6));
    return { secondsMs: date.getTime() - zoneOffsetMs(zone), micro };
}

function renderUtc(secondsMs: number, micro: number): string {
    if (!Number.isFinite(secondsMs) || !Number.isInteger(micro) || micro < 0 || micro > 999_999) {
        throw new InvalidTimestampError(`${secondsMs}+${micro}`);
    }
    const iso = new Date(secondsMs).toISOString();
    // `iso` is `YYYY-MM-DDTHH:MM:SS.sssZ`; replace the millisecond fraction with
    // the canonical microsecond one.
    return `${iso.slice(0, -5)}.${String(micro).padStart(6, "0")}Z`;
}

/**
 * Converts any readable ISO-8601 timestamp (any offset, 0-9 fractional digits)
 * to `YYYY-MM-DDTHH:MM:SS.ffffffZ`, preserving microseconds and truncating
 * beyond 6 digits. Date-only values are never passed here.
 */
export function canonicalTimestamp(value: string): string {
    const { secondsMs, micro } = parseParts(value);
    return renderUtc(secondsMs, micro);
}

/** Renders a `Date` in canonical form (microseconds = `000`). */
export function nowTimestamp(date: Date): string {
    return `${date.toISOString().slice(0, -1)}000Z`;
}

/**
 * Negative, zero or positive by moment. Inputs may be any readable ISO-8601
 * form; each is canonicalized before the fixed-width string comparison, so the
 * result never depends on the writer's original offset or precision.
 */
export function compareTimestamps(a: string, b: string): number {
    const canonicalA = canonicalTimestamp(a);
    const canonicalB = canonicalTimestamp(b);
    if (canonicalA === canonicalB) return 0;
    return canonicalA < canonicalB ? -1 : 1;
}

/**
 * True when two **Edit times** name the same moment. Stamps are canonical after
 * the staging upgrade and transport canonicalization, but a same-moment stamp
 * written by an older writer (`Z` with 3 digits, `+00:00` with 2) must still
 * compare equal. Unreadable stamps fall back to exact text equality.
 */
export function sameTimestamp(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a === null || a === undefined || b === null || b === undefined) return a === b;
    let canonicalA: string;
    let canonicalB: string;
    try {
        canonicalA = canonicalTimestamp(a);
    } catch {
        return a === b;
    }
    try {
        canonicalB = canonicalTimestamp(b);
    } catch {
        return a === b;
    }
    return canonicalA === canonicalB;
}

/** The canonical moment exactly 1 microsecond after `value`. */
export function strictlyAfter(value: string): string {
    const { secondsMs, micro } = parseParts(canonicalTimestamp(value));
    const totalMicro = micro + 1;
    const carrySeconds = Math.floor(totalMicro / 1_000_000);
    return renderUtc(secondsMs + carrySeconds * 1_000, totalMicro % 1_000_000);
}

/** Canonicalizes a readable stamp and leaves an unreadable one untouched. */
export function tryCanonicalTimestamp(value: string): string {
    try {
        return canonicalTimestamp(value);
    } catch {
        return value;
    }
}

/**
 * Timestamp fields carried inside each staged value. This mirrors the pull's
 * per-table timestamp columns (R-2) in the domain's camelCase shape. Date-only
 * fields (`dueDate`, `birthDate`, `periodStart`, `cadenceAnchorAt`,
 * `lastBuiltPeriodStart`) and text ids are deliberately absent, as are JSONB
 * contents (`timer`, the PM document, goal `metric`/`planned`).
 */
export const VALUE_TIMESTAMP_FIELDS = {
    task: ["created_at", "completed_at"],
    log: ["finished_at"],
    habit: ["createdAt", "updatedAt"],
    habitCompletion: ["createdAt", "updatedAt"],
    todo: ["createdAt", "updatedAt"],
    todoCompletion: ["createdAt", "updatedAt"],
    petActivity: ["timestamp", "scheduleOccurrenceStart", "createdAt"],
    petProfile: ["createdAt", "updatedAt"],
    petSchedule: ["createdAt", "updatedAt"],
    petNap: ["start", "end", "createdAt", "updatedAt"],
    petWeight: ["timestamp", "createdAt", "updatedAt"],
    petTrainingSkill: ["resolvedAt", "createdAt", "updatedAt"],
    petFixation: ["resolvedAt", "createdAt", "updatedAt"],
    petNotableEvent: ["timestamp", "createdAt", "updatedAt"],
    goalTracker: ["createdAt", "updatedAt"],
    goal: ["achievedAt", "droppedAt", "createdAt", "updatedAt"],
    goalCheckIn: ["createdAt", "updatedAt"],
    energyEntry: ["created_at", "updated_at"],
} as const satisfies Record<string, readonly string[]>;

/**
 * Canonicalizes the named timestamp fields of one value. A field that cannot be
 * parsed is left as-is so F-001's unreadable-stamp handling (skip / ADR-0002
 * recovery) still applies. Returns the same object when nothing changed.
 */
export function canonicalizeTimestampFields<T>(value: T, fields: readonly string[]): T {
    if (value === null || typeof value !== "object") return value;
    const record = value as Record<string, unknown>;
    let changed = false;
    const next: Record<string, unknown> = { ...record };
    for (const field of fields) {
        const current = next[field];
        if (typeof current !== "string") continue;
        const canonical = tryCanonicalTimestamp(current);
        if (canonical !== current) {
            next[field] = canonical;
            changed = true;
        }
    }
    return changed ? (next as T) : value;
}
