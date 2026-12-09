export const MIN_PROJECT_PRIORITY = 0;
export const MAX_PROJECT_PRIORITY = 99;

/** Returns the value if it is an integer in 0..99, otherwise undefined. */
export function normalizeProjectPriority(value: unknown): number | undefined {
    if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
    if (value < MIN_PROJECT_PRIORITY || value > MAX_PROJECT_PRIORITY) return undefined;
    return value;
}
