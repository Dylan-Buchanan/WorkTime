/** A choice that belongs to one Surface. It is never synced or staged. */
export interface SurfacePreference<T> {
    get(): T;
    set(value: T): void;
    subscribe(listener: (value: T) => void): () => void;
}

export interface SurfacePreferenceOptions<T> {
    key: string;
    fallback: T;
    /** Returns null for an unusable value, which then reads as the fallback. */
    parse(raw: string): T | null;
    serialize(value: T): string;
}

export function createSurfacePreference<T>({
    key,
    fallback,
    parse,
    serialize,
}: SurfacePreferenceOptions<T>): SurfacePreference<T> {
    let current = fallback;
    // While true, storage is missing the latest choice, so reads must not use it.
    let writeFailed = false;
    const listeners = new Set<(value: T) => void>();

    const get = (): T => {
        if (writeFailed) return current;
        try {
            const raw = localStorage.getItem(key);
            current = raw === null ? fallback : parse(raw) ?? fallback;
        } catch {
            // Storage is blocked; the last known value still applies.
        }
        return current;
    };

    const notify = (value: T) => listeners.forEach((listener) => listener(value));

    const handleStorage = (event: StorageEvent) => {
        // A null key means another tab cleared all of storage.
        if (event.key !== null && event.key !== key) return;
        // Another tab's change is newer than a choice this tab could not store.
        writeFailed = false;
        notify(get());
    };

    return {
        get,
        set: (value) => {
            current = value;
            try {
                localStorage.setItem(key, serialize(value));
                writeFailed = false;
            } catch {
                writeFailed = true;
            }
            notify(value);
        },
        subscribe: (listener) => {
            if (listeners.size === 0) window.addEventListener("storage", handleStorage);
            listeners.add(listener);
            return () => {
                if (listeners.delete(listener) && listeners.size === 0) {
                    window.removeEventListener("storage", handleStorage);
                }
            };
        },
    };
}
