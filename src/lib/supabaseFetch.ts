/**
 * The per-request limit for every Supabase call the app makes — PostgREST
 * pulls and RPCs, plus GoTrue `getSession` / `refreshSession`. A request that
 * runs longer is aborted and reported as `DataAccessNetworkError("timeout")`.
 * The limit covers the whole exchange: the wait for the response headers *and*
 * the time it takes to read the response body.
 */
export const SUPABASE_REQUEST_TIMEOUT_MS = 20_000;

/**
 * The limit for a Supabase Edge Function call (`/functions/v1/<name>`): the
 * integrations and the invite-signup function. Those do slow third-party work
 * server-side, so they get a longer wait than an ordinary database round trip
 * (user decision 2026-12-01). Every other Supabase request keeps the 20 s limit.
 */
export const SUPABASE_FUNCTION_TIMEOUT_MS = 120_000;

/** The `/functions/v1/` path segment, as a path — never a substring of a query. */
const EDGE_FUNCTION_PATH = /\/functions\/v1(?:\/|$)/;

/** A base that only exists so a relative request string still parses. */
const PARSE_BASE_URL = "https://supabase.invalid";

function requestHref(input: RequestInfo | URL): string {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

function requestPathname(input: RequestInfo | URL): string {
    try {
        return new URL(requestHref(input), PARSE_BASE_URL).pathname;
    } catch {
        return "";
    }
}

/**
 * The limit this request gets: the longer one for an Edge Function path, the
 * ordinary one otherwise. Reads the URL from a string, a `URL` or a `Request`,
 * and compares the parsed path so a `/functions/v1/` inside a query string is
 * just a query string.
 */
export function supabaseRequestTimeoutMs(input: RequestInfo | URL): number {
    return EDGE_FUNCTION_PATH.test(requestPathname(input)) ? SUPABASE_FUNCTION_TIMEOUT_MS : SUPABASE_REQUEST_TIMEOUT_MS;
}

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
 * limit's wait rather than four. The message marker above is what separates it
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
 *
 * The abort's reason is the timeout marker itself, so everything downstream of
 * the signal — `fetch` and any body read — rejects with the same message the
 * data access layer maps to `kind: "timeout"`.
 */
function requestDeadline(timeoutMs: number): RequestDeadline {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(requestTimeoutError(timeoutMs)), timeoutMs);
    return { signal: controller.signal, cancel: () => clearTimeout(timer) };
}

interface CombinedSignal {
    signal: AbortSignal;
    /** Removes every listener this combination added to the source signals. */
    detach: () => void;
}

/** Combines the request's deadline with any caller signal (first abort wins). */
function combineSignals(signals: AbortSignal[]): CombinedSignal {
    if (signals.length === 1) return { signal: signals[0], detach: () => {} };
    const controller = new AbortController();
    const links = signals.map((signal) => ({
        signal,
        forward: () => controller.abort(signal.reason),
    }));
    for (const link of links) {
        if (link.signal.aborted) {
            controller.abort(link.signal.reason);
            break;
        }
        link.signal.addEventListener("abort", link.forward, { once: true });
    }
    return {
        signal: controller.signal,
        detach: () => {
            for (const link of links) link.signal.removeEventListener("abort", link.forward);
        },
    };
}

interface RequestLimit {
    /** Rejects when the limit or the caller stops the request; never resolves. */
    failure: Promise<never>;
    /** Ends the request once, after headers or the body has settled. */
    settle: () => void;
}

/**
 * Ties the deadline, the caller's signal and the request together. `settle` is
 * idempotent and is the only place the timer and the listeners are released, so
 * they live exactly as long as the request does.
 */
function createRequestLimit(
    caller: AbortSignal | undefined,
    combined: CombinedSignal,
    deadline: RequestDeadline,
    timeoutMs: number,
): RequestLimit {
    let settled = false;
    let detach = () => {};
    const failure = new Promise<never>((_resolve, reject) => {
        const onDeadline = () => reject(deadline.signal.reason ?? requestTimeoutError(timeoutMs));
        const onCallerAbort = () => {
            if (caller) reject(callerAbortError(caller));
        };
        deadline.signal.addEventListener("abort", onDeadline, { once: true });
        caller?.addEventListener("abort", onCallerAbort, { once: true });
        detach = () => {
            deadline.signal.removeEventListener("abort", onDeadline);
            caller?.removeEventListener("abort", onCallerAbort);
        };
    });
    // The limit can fire after the body already settled the request; nobody is
    // racing `failure` by then, and an unhandled rejection would be noise.
    void failure.catch(() => {});

    return {
        failure,
        settle: () => {
            if (settled) return;
            settled = true;
            detach();
            combined.detach();
            deadline.cancel();
        },
    };
}

const BODY_READERS = ["text", "json", "arrayBuffer", "blob", "formData"] as const;

/**
 * Wraps a directly-read body stream so the limit covers it too: the deadline is
 * released when the stream closes, errors or is cancelled.
 */
function limitBodyStream(source: ReadableStream<Uint8Array>, limit: RequestLimit): ReadableStream<Uint8Array> {
    const reader = source.getReader();
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const chunk = await Promise.race([reader.read(), limit.failure]);
                if (chunk.done) {
                    limit.settle();
                    controller.close();
                    return;
                }
                controller.enqueue(chunk.value);
            } catch (error) {
                limit.settle();
                controller.error(error);
            }
        },
        cancel(reason) {
            limit.settle();
            return reader.cancel(reason);
        },
    });
}

/**
 * Binds the limit to the response body. Headers alone do not settle a request:
 * the deadline stays armed until every body reader — `text`, `json`,
 * `arrayBuffer`, `blob`, `formData`, or the body stream itself — has finished or
 * failed. A response with no body (204, HEAD) settles immediately.
 *
 * The methods are redefined on the `Response` instance so the caller keeps the
 * exact object `fetch` produced, and reading the body through it races the
 * limit's failure, which is the same timeout marker a stalled `fetch` gets.
 */
function guardResponseBody(response: Response, limit: RequestLimit): Response {
    const source = response.body;
    if (!source) {
        limit.settle();
        return response;
    }
    const guard = <T>(work: Promise<T>): Promise<T> => Promise.race([work, limit.failure]).finally(limit.settle);
    for (const name of BODY_READERS) {
        const reader = response[name];
        if (typeof reader !== "function") continue;
        Object.defineProperty(response, name, {
            configurable: true,
            writable: true,
            value: (...args: unknown[]) => guard((reader as (...a: unknown[]) => Promise<unknown>).apply(response, args)),
        });
    }
    if (typeof (source as ReadableStream<Uint8Array>).getReader !== "function") return response;
    let wrapped: ReadableStream<Uint8Array> | null = null;
    Object.defineProperty(response, "body", {
        configurable: true,
        get: () => {
            if (wrapped === null) wrapped = limitBodyStream(source, limit);
            return wrapped;
        },
    });
    return response;
}

/**
 * Wraps the runtime `fetch` so every request carries the request limit —
 * 20 s by default, 2 minutes for an Edge Function path — whether it comes from
 * PostgREST, GoTrue, Storage or the integrations. `timeoutMs` overrides the
 * choice for every request (the tests use it; production leaves it out).
 * A caller's own signal is honoured too, and the two outcomes stay
 * distinguishable: the caller's abort rethrows the caller's reason, while the
 * limit rethrows the timeout marker. Rejecting from the limit's own abort event
 * (not only from `fetch`) also covers a fetch implementation that ignores the
 * signal it is given, and keeps the body inside the same deadline.
 */
export function createSupabaseFetch(baseFetch: Fetch, timeoutMs?: number): Fetch {
    return async (input, init) => {
        const limitMs = timeoutMs ?? supabaseRequestTimeoutMs(input);
        const caller = init?.signal ?? undefined;
        // An already-cancelled request must fail as a caller abort, not as a
        // deadline the caller never waited for.
        if (caller?.aborted) return baseFetch(input, init);

        const deadline = requestDeadline(limitMs);
        const combined = caller ? combineSignals([caller, deadline.signal]) : { signal: deadline.signal, detach: () => {} };
        const limit = createRequestLimit(caller, combined, deadline, limitMs);
        try {
            const response = await Promise.race([baseFetch(input, { ...init, signal: combined.signal }), limit.failure]);
            // The request is not over at the headers: the body reader settles it.
            return guardResponseBody(response, limit);
        } catch (error) {
            limit.settle();
            // The runtime reports an abort with its own reason (a DOMException
            // named `AbortError`); report the limit through one marker on every
            // path so the data access layer can tell it from the caller's abort.
            if (deadline.signal.aborted && !caller?.aborted) throw requestTimeoutError(limitMs);
            throw error;
        }
    };
}
