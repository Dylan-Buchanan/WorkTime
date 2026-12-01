/**
 * Key-order-insensitive serialization for persisted values. Supabase stores the
 * singleton JSONB rows and any nested timer/task JSON with its own object key
 * ordering, so a client value compared against a freshly pulled snapshot must
 * not report a spurious difference just because the server reordered keys.
 * Change detection, pending counting, and LWW merges all use this comparison.
 *
 * Two keys carry fractional Work period credit: `completed_pomodoros` on a
 * Task and `duration_minutes` on a Slice log. The database used to store both as
 * `real` (single precision) while the engine credits them in double precision,
 * so a value such as `0.1 + 0.2` came back rounded as `0.3`. Per ADR-0001 both
 * columns are now `double precision`, but rows written before that migration
 * stay rounded; comparison therefore treats a number under either key as equal
 * when it matches at single precision (`Math.fround`). No other key, and no
 * other number, gets that tolerance.
 */

/** Keys that hold fractional Work period credit (ADR-0001). */
const CREDIT_VALUE_KEYS: ReadonlySet<string> = new Set(["completed_pomodoros", "duration_minutes"]);

/** True when a property name holds fractional Work period credit. */
export function isCreditValueKey(key: string): boolean {
    return CREDIT_VALUE_KEYS.has(key);
}

/**
 * Compares two credit values. Two numbers are equal when they match at single
 * precision (`Math.fround`), matching how the retired `real` columns rounded
 * them; every other value falls back to strict equality.
 */
export function creditValuesEqual(a: unknown, b: unknown): boolean {
    if (typeof a === "number" && typeof b === "number") return Math.fround(a) === Math.fround(b);
    return a === b;
}

/** Sorts object keys recursively so the canonical JSON is independent of insertion order. */
export function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
    }
    if (value !== null && typeof value === "object") {
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record)
            .filter((key) => record[key] !== undefined)
            .sort();
        return `{${keys
            .map((key) => {
                const child = record[key];
                const comparable = typeof child === "number" && isCreditValueKey(key) ? Math.fround(child) : child;
                return `${JSON.stringify(key)}:${canonicalJson(comparable)}`;
            })
            .join(",")}}`;
    }
    if (value === undefined || (typeof value === "number" && Number.isNaN(value))) {
        return "null";
    }
    return JSON.stringify(value);
}

/** Deep equality that ignores object key ordering (values must still match). */
export function deepValuesEqual(a: unknown, b: unknown): boolean {
    return canonicalJson(a) === canonicalJson(b);
}
