/**
 * The per-request limit for every Supabase call the app makes — PostgREST
 * pulls and RPCs, plus GoTrue `getSession` / `refreshSession`. A request that
 * runs longer is aborted and reported as `DataAccessNetworkError("timeout")`.
 */
export const SUPABASE_REQUEST_TIMEOUT_MS = 20_000;

/**
 * The message the limit's error carries. supabase-js flattens a thrown fetch
 * error differently per client (`<name>: <message>` from postgrest-js, the bare
 * `<message>` from GoTrue), so the text is the one field both preserve and the
 * data access layer can use to tell a timeout from a caller abort.
 */
export function requestTimeoutMessage(timeoutMs = SUPABASE_REQUEST_TIMEOUT_MS): string {
    return `Supabase request timed out after ${timeoutMs} ms`;
}

const REQUEST_TIMEOUT_MESSAGE = /Supabase request timed out after \d+ ms/;

/** True when a flattened PostgREST/Auth message came from the request limit. */
export function isRequestTimeoutMessage(message: string): boolean {
    return REQUEST_TIMEOUT_MESSAGE.test(message);
}

type Fetch = typeof fetch;

/**
 * The limit's error is named `AbortError` on purpose: postgrest-js rethrows an
 * abort instead of retrying an idempotent request, so a hung request costs one
 * 20 s wait rather than four. The message marker above is what separates it
 * from a caller-initiated abort, which is also an `AbortError`.
 */
function requestTimeoutError(timeoutMs: number): Error {
    const error = new Error(requestTimeoutMessage(timeoutMs));
    error.name = "AbortError";
    return error;
}

/** Rejects with the caller's own reason so it is never mistaken for a timeout. */
function callerAbortError(signal: AbortSignal): Error {
    const reason: unknown = signal.reason;
    if (reason instanceof Error) return reason;
    const error = new Error("The request was aborted.");
    error.name = "AbortError";
    return error;
}

interface RequestDeadline {
    signal: AbortSignal;
    cancel: () => void;
}

/**
 * The signal that aborts one request at the limit. This is the manual
 * equivalent of `AbortSignal.timeout`: a controller plus the global timer. The
 * timer is what makes the limit one mechanism — it can reject a request whose
 * `fetch` ignores the signal it was handed, and it is the same clock the unit
 * tests' fake timers drive.
 */
function requestDeadline(timeoutMs: number): RequestDeadline {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return { signal: controller.signal, cancel: () => clearTimeout(timer) };
}

/** Combines the request's deadline with any caller signal (first abort wins). */
function combineSignals(signals: AbortSignal[]): AbortSignal {
    if (signals.length === 1) return signals[0];
    const controller = new AbortController();
    for (const signal of signals) {
        if (signal.aborted) {
            controller.abort(signal.reason);
            return controller.signal;
        }
        signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
    }
    return controller.signal;
}

/**
 * Wraps the runtime `fetch` so every request carries the 20 s limit, whether it
 * comes from PostgREST, GoTrue or Storage. A caller's own signal is honoured
 * too, and the two outcomes stay distinguishable: the caller's abort rethrows
 * the caller's reason, while the limit rethrows the timeout marker. Rejecting
 * from the limit's own abort event (not only from `fetch`) also covers a fetch
 * implementation that ignores the signal it is given.
 */
export function createSupabaseFetch(baseFetch: Fetch, timeoutMs = SUPABASE_REQUEST_TIMEOUT_MS): Fetch {
    return async (input, init) => {
        const callerSignal = init?.signal ?? undefined;
        // An already-cancelled request must fail as a caller abort, not as a
        // deadline the caller never waited for.
        if (callerSignal?.aborted) return baseFetch(input, init);

        const deadline = requestDeadline(timeoutMs);
        const signal = callerSignal ? combineSignals([callerSignal, deadline.signal]) : deadline.signal;
        const caller = callerSignal;
        let stopListening = () => {};
        const aborted = new Promise<never>((_resolve, reject) => {
            const onDeadline = () => reject(requestTimeoutError(timeoutMs));
            const onCallerAbort = () => {
                if (caller) reject(callerAbortError(caller));
            };
            deadline.signal.addEventListener("abort", onDeadline, { once: true });
            caller?.addEventListener("abort", onCallerAbort, { once: true });
            stopListening = () => {
                deadline.signal.removeEventListener("abort", onDeadline);
                caller?.removeEventListener("abort", onCallerAbort);
            };
        });

        try {
            return await Promise.race([baseFetch(input, { ...init, signal }), aborted]);
        } catch (error) {
            // The runtime reports an abort with its own reason (a DOMException
            // named `AbortError`); report the limit through one marker on every
            // path so the data access layer can tell it from the caller's abort.
            if (deadline.signal.aborted && !caller?.aborted) throw requestTimeoutError(timeoutMs);
            throw error;
        } finally {
            stopListening();
            deadline.cancel();
        }
    };
}
