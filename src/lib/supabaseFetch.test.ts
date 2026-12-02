import { describe, expect, it, vi } from "vitest";
import {
    createSupabaseFetch,
    isRequestTimeoutMessage,
    requestTimeoutMessage,
    SUPABASE_FUNCTION_TIMEOUT_MS,
    SUPABASE_REQUEST_TIMEOUT_MS,
    supabaseRequestTimeoutMs,
} from "./supabaseFetch";

const REQUEST_URL = "https://worktime.test/rest/v1/tasks";
const FUNCTIONS_URL = "https://worktime.test/functions/v1/linear-sync";
const AUTH_URL = "https://worktime.test/auth/v1/token?grant_type=refresh_token";

/** A fetch that never settles — the shape a hung socket has to the caller. */
function hangingFetch(): typeof fetch {
    return vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
}

const RESPONSE = { ok: true, status: 200 } as unknown as Response;

/** A response whose headers arrived but whose body never delivers a byte. */
function stalledBodyResponse(): Response {
    return new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 });
}

describe("createSupabaseFetch", () => {
    it("fails a request that outlives the 20 s limit with the timeout marker", async () => {
        vi.useFakeTimers();
        try {
            const baseFetch = hangingFetch();
            const request = createSupabaseFetch(baseFetch)(REQUEST_URL);
            const assertion = expect(request).rejects.toMatchObject({
                name: "AbortError",
                message: requestTimeoutMessage(SUPABASE_REQUEST_TIMEOUT_MS),
            });

            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS - 1);
            expect(baseFetch).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);

            await assertion;
            expect(isRequestTimeoutMessage(requestTimeoutMessage())).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("aborts the request it passes down when the limit fires", async () => {
        vi.useFakeTimers();
        try {
            let signal: AbortSignal | undefined;
            const baseFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
                signal = init?.signal ?? undefined;
                return new Promise<Response>(() => {});
            }) as unknown as typeof fetch;

            const request = createSupabaseFetch(baseFetch)(REQUEST_URL);
            const assertion = expect(request).rejects.toMatchObject({ name: "AbortError" });
            expect(signal?.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS);
            await assertion;
            expect(signal?.aborted).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not report the caller's own abort as a timeout", async () => {
        vi.useFakeTimers();
        try {
            const controller = new AbortController();
            const request = createSupabaseFetch(hangingFetch())(REQUEST_URL, { signal: controller.signal });
            const settled = request.catch((error: unknown) => error);

            controller.abort();
            const failure = await settled;

            expect(failure).toMatchObject({ name: "AbortError" });
            expect(isRequestTimeoutMessage(String((failure as Error).message))).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps a caller's abort reason instead of replacing it", async () => {
        vi.useFakeTimers();
        try {
            const controller = new AbortController();
            const reason = new Error("navigation cancelled");
            const request = createSupabaseFetch(hangingFetch())(REQUEST_URL, { signal: controller.signal });
            const settled = request.catch((error: unknown) => error);

            controller.abort(reason);

            expect(await settled).toBe(reason);
        } finally {
            vi.useRealTimers();
        }
    });

    it("hands an already-cancelled request to fetch with the caller's own signal", async () => {
        const controller = new AbortController();
        controller.abort();
        let seen: AbortSignal | undefined;
        const baseFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            seen = init?.signal ?? undefined;
            return RESPONSE;
        }) as unknown as typeof fetch;

        await createSupabaseFetch(baseFetch)(REQUEST_URL, { signal: controller.signal });

        expect(seen).toBe(controller.signal);
        expect(baseFetch).toHaveBeenCalledTimes(1);
    });

    it("passes a normal response through and leaves the limit behind", async () => {
        vi.useFakeTimers();
        try {
            const baseFetch = vi.fn(async () => RESPONSE) as unknown as typeof fetch;
            const request = createSupabaseFetch(baseFetch);

            await expect(request(REQUEST_URL)).resolves.toBe(RESPONSE);
            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS);

            expect(baseFetch).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("combines the caller's signal with the limit", async () => {
        const controller = new AbortController();
        let signal: AbortSignal | undefined;
        const baseFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            signal = init?.signal ?? undefined;
            return new Promise<Response>(() => {});
        }) as unknown as typeof fetch;

        const request = createSupabaseFetch(baseFetch)(REQUEST_URL, { signal: controller.signal });
        const settled = request.catch((error: unknown) => error);
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(signal).not.toBe(controller.signal);

        controller.abort();
        expect(signal?.aborted).toBe(true);
        await settled;
    });

    it("keeps the limit armed when the headers arrive but the body stalls", async () => {
        vi.useFakeTimers();
        try {
            const baseFetch = vi.fn(async () => stalledBodyResponse()) as unknown as typeof fetch;
            const response = await createSupabaseFetch(baseFetch)(REQUEST_URL);
            const body = response.text();
            const assertion = expect(body).rejects.toMatchObject({
                name: "AbortError",
                message: requestTimeoutMessage(SUPABASE_REQUEST_TIMEOUT_MS),
            });

            // The headers alone do not end the request: the deadline is still
            // armed while the body is outstanding.
            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS - 1);
            expect(vi.getTimerCount()).toBe(1);
            await vi.advanceTimersByTimeAsync(1);

            await assertion;
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it("clears the limit once the body is fully read", async () => {
        vi.useFakeTimers();
        try {
            let signal: AbortSignal | undefined;
            const baseFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
                signal = init?.signal ?? undefined;
                return new Response('{"ok":true}', { status: 200 });
            }) as unknown as typeof fetch;

            const response = await createSupabaseFetch(baseFetch)(REQUEST_URL);
            expect(vi.getTimerCount()).toBe(1);

            await expect(response.json()).resolves.toEqual({ ok: true });
            expect(vi.getTimerCount()).toBe(0);

            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS);
            expect(signal?.aborted).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not report a caller abort during the body read as a timeout", async () => {
        vi.useFakeTimers();
        try {
            const controller = new AbortController();
            const baseFetch = vi.fn(async () => stalledBodyResponse()) as unknown as typeof fetch;
            const response = await createSupabaseFetch(baseFetch)(REQUEST_URL, { signal: controller.signal });
            const settled = response.text().catch((error: unknown) => error);

            controller.abort();

            const failure = await settled;
            expect(failure).toMatchObject({ name: "AbortError" });
            expect(isRequestTimeoutMessage(String((failure as Error).message))).toBe(false);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it("removes every listener it added to the caller's signal once the request settles", async () => {
        const controller = new AbortController();
        const added = vi.spyOn(controller.signal, "addEventListener");
        const removed = vi.spyOn(controller.signal, "removeEventListener");
        const baseFetch = vi.fn(async () => RESPONSE) as unknown as typeof fetch;

        await createSupabaseFetch(baseFetch)(REQUEST_URL, { signal: controller.signal });

        expect(added).toHaveBeenCalled();
        for (const [, listener] of added.mock.calls) {
            expect(removed.mock.calls.some(([, candidate]) => candidate === listener)).toBe(true);
        }
        expect(removed.mock.calls).toHaveLength(added.mock.calls.length);
    });
});

describe("per-request limit", () => {
    const limitCases: Array<{ label: string; input: RequestInfo | URL; expected: number }> = [
        { label: "a REST path", input: REQUEST_URL, expected: SUPABASE_REQUEST_TIMEOUT_MS },
        { label: "an auth path", input: AUTH_URL, expected: SUPABASE_REQUEST_TIMEOUT_MS },
        { label: "an Edge Function path", input: FUNCTIONS_URL, expected: SUPABASE_FUNCTION_TIMEOUT_MS },
        {
            label: "an Edge Function path with no trailing segment",
            input: "https://worktime.test/functions/v1",
            expected: SUPABASE_FUNCTION_TIMEOUT_MS,
        },
        { label: "a URL object for an Edge Function", input: new URL(FUNCTIONS_URL), expected: SUPABASE_FUNCTION_TIMEOUT_MS },
        {
            label: "a Request object for an Edge Function",
            input: new Request(FUNCTIONS_URL),
            expected: SUPABASE_FUNCTION_TIMEOUT_MS,
        },
        {
            label: "a REST path carrying the segment only in its query",
            input: "https://worktime.test/rest/v1/tasks?note=eq./functions/v1/linear-sync",
            expected: SUPABASE_REQUEST_TIMEOUT_MS,
        },
    ];

    it.each(limitCases)("chooses the limit for $label", ({ input, expected }) => {
        expect(supabaseRequestTimeoutMs(input)).toBe(expected);
    });

    it("leaves an Edge Function call running at 20 s and aborts it at 2 minutes", async () => {
        vi.useFakeTimers();
        try {
            const baseFetch = hangingFetch();
            const settled = createSupabaseFetch(baseFetch)(FUNCTIONS_URL).catch((error: unknown) => error);

            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS);
            expect(baseFetch).toHaveBeenCalledTimes(1);
            // The ordinary limit would have fired by now; this one is still armed.
            expect(vi.getTimerCount()).toBe(1);

            await vi.advanceTimersByTimeAsync(SUPABASE_FUNCTION_TIMEOUT_MS - SUPABASE_REQUEST_TIMEOUT_MS);

            expect(await settled).toMatchObject({
                name: "AbortError",
                message: requestTimeoutMessage(SUPABASE_FUNCTION_TIMEOUT_MS),
            });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps an Edge Function call's 2-minute limit armed over its body", async () => {
        vi.useFakeTimers();
        try {
            const baseFetch = vi.fn(async () => stalledBodyResponse()) as unknown as typeof fetch;
            const response = await createSupabaseFetch(baseFetch)(FUNCTIONS_URL);
            const body = response.text().catch((error: unknown) => error);

            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS);
            expect(vi.getTimerCount()).toBe(1);

            await vi.advanceTimersByTimeAsync(SUPABASE_FUNCTION_TIMEOUT_MS - SUPABASE_REQUEST_TIMEOUT_MS);

            expect(await body).toMatchObject({
                name: "AbortError",
                message: requestTimeoutMessage(SUPABASE_FUNCTION_TIMEOUT_MS),
            });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["a REST request", REQUEST_URL],
        ["an auth request", AUTH_URL],
        ["a request whose query mentions /functions/v1/", "https://worktime.test/rest/v1/tasks?note=eq./functions/v1/linear-sync"],
    ])("still times out %s at 20 s", async (_label, url) => {
        vi.useFakeTimers();
        try {
            const settled = createSupabaseFetch(hangingFetch())(url).catch((error: unknown) => error);

            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS - 1);
            expect(vi.getTimerCount()).toBe(1);
            await vi.advanceTimersByTimeAsync(1);

            expect(await settled).toMatchObject({
                name: "AbortError",
                message: requestTimeoutMessage(SUPABASE_REQUEST_TIMEOUT_MS),
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it("reads an Edge Function limit from a Request object input", async () => {
        vi.useFakeTimers();
        try {
            const settled = createSupabaseFetch(hangingFetch())(new Request(FUNCTIONS_URL)).catch(
                (error: unknown) => error,
            );

            await vi.advanceTimersByTimeAsync(SUPABASE_REQUEST_TIMEOUT_MS);
            expect(vi.getTimerCount()).toBe(1);
            await vi.advanceTimersByTimeAsync(SUPABASE_FUNCTION_TIMEOUT_MS - SUPABASE_REQUEST_TIMEOUT_MS);

            expect(await settled).toMatchObject({
                name: "AbortError",
                message: requestTimeoutMessage(SUPABASE_FUNCTION_TIMEOUT_MS),
            });
        } finally {
            vi.useRealTimers();
        }
    });
});
