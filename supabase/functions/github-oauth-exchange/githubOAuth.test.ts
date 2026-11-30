import { describe, expect, it, vi } from "vitest";
import { revokeGitHubGrant } from "./githubOAuth.ts";

const credentials = { clientId: "client-id", clientSecret: "client-secret", token: "gho_token" };

describe("revokeGitHubGrant", () => {
    it("revokes the whole grant with the OAuth App's basic credentials", async () => {
        const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));

        await expect(revokeGitHubGrant(credentials, fetcher)).resolves.toBe("revoked");
        expect(fetcher).toHaveBeenCalledOnce();
        const [url, init] = fetcher.mock.calls[0];
        expect(url).toBe("https://api.github.com/applications/client-id/grant");
        expect(init).toMatchObject({
            method: "DELETE",
            headers: {
                Authorization: `Basic ${btoa("client-id:client-secret")}`,
                "X-GitHub-Api-Version": "2022-11-28",
            },
        });
        expect(JSON.parse(String(init.body))).toEqual({ access_token: "gho_token" });
    });

    it.each([404, 422])("treats GitHub %s as an already-revoked grant", async (status) => {
        const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "gone" }), { status }));
        await expect(revokeGitHubGrant(credentials, fetcher)).resolves.toBe("already-revoked");
    });

    it.each([401, 500, 503])("reports GitHub %s as a failed revoke", async (status) => {
        const fetcher = vi.fn().mockResolvedValue(new Response(null, { status }));
        await expect(revokeGitHubGrant(credentials, fetcher)).resolves.toBe("failed");
    });

    it("reports an unreachable GitHub as a failed revoke", async () => {
        const fetcher = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
        await expect(revokeGitHubGrant(credentials, fetcher)).resolves.toBe("failed");
    });

    it("skips the request when there is no stored token or no credentials", async () => {
        const fetcher = vi.fn();
        await expect(revokeGitHubGrant({ ...credentials, token: " " }, fetcher)).resolves.toBe("already-revoked");
        await expect(revokeGitHubGrant({ ...credentials, clientSecret: "" }, fetcher)).resolves.toBe("failed");
        expect(fetcher).not.toHaveBeenCalled();
    });
});
