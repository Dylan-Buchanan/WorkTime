import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
    buildGitHubAuthorizationUrl,
    exchangeGitHubAuthorizationCode,
    fetchGitHubUsername,
    GitHubOAuthError,
    revokeGitHubGrant,
} from "./githubOAuth.ts";

const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
};

function jsonResponse(body: Record<string, unknown>, status: number): Response {
    return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function bearerToken(request: Request): string | null {
    return request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || null;
}

interface Dependencies {
    createClient: (url: string, key: string, options: { auth: {
        persistSession: boolean; autoRefreshToken: boolean; detectSessionInUrl: boolean;
    } }) => SupabaseClient;
    env: (name: string) => string | undefined;
    fetch?: typeof fetch;
}

function githubEnvironment(env: Dependencies["env"]): { clientId: string; clientSecret: string; redirectUri: string } | null {
    const clientId = env("INTEGRATION_GITHUB_OAUTH_CLIENT_ID")?.trim();
    const clientSecret = env("INTEGRATION_GITHUB_OAUTH_CLIENT_SECRET")?.trim();
    const redirectUri = env("INTEGRATION_GITHUB_OAUTH_REDIRECT_URI")?.trim();
    return clientId && clientSecret && redirectUri ? { clientId, clientSecret, redirectUri } : null;
}

// Keep the HTTP boundary testable without starting a Deno server or calling GitHub.
export function createGitHubOAuthExchangeHandler(dependencies: Dependencies): (request: Request) => Promise<Response> {
    const fetcher = dependencies.fetch ?? ((input, init) => fetch(input, init));
    return async (request) => {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
        if (request.method !== "POST") return jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405);

        const accessToken = bearerToken(request);
        if (!accessToken) return jsonResponse({ error: "Authentication required", code: "AUTH_REQUIRED" }, 401);

        const supabaseUrl = dependencies.env("SUPABASE_URL");
        const serviceRoleKey = dependencies.env("SUPABASE_SERVICE_ROLE_KEY");
        if (!supabaseUrl || !serviceRoleKey) {
            return jsonResponse({ error: "GitHub authorization failed", code: "EXCHANGE_FAILED" }, 500);
        }
        const supabase = dependencies.createClient(supabaseUrl, serviceRoleKey, {
            auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        const { data: userData, error: userError } = await supabase.auth.getUser(accessToken);
        if (userError || !userData.user) return jsonResponse({ error: "Authentication required", code: "AUTH_REQUIRED" }, 401);

        const github = githubEnvironment(dependencies.env);
        if (!github) return jsonResponse({ error: "GitHub is not configured", code: "GITHUB_NOT_CONFIGURED" }, 503);

        let body: Record<string, unknown>;
        try {
            const value: unknown = await request.json();
            body = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
        } catch {
            body = {};
        }

        try {
            if (body.action === "start") {
                if (typeof body.state !== "string" || !body.state.trim()) {
                    return jsonResponse({ error: "OAuth state is required", code: "INVALID_REQUEST" }, 400);
                }
                return jsonResponse({ authorization_url: buildGitHubAuthorizationUrl({
                    clientId: github.clientId,
                    redirectUri: github.redirectUri,
                    state: body.state,
                }) }, 200);
            }

            if (body.action === "disconnect") {
                const ownerId = userData.user.id;
                const { data: row, error: readError } = await supabase
                    .from("github_settings")
                    .select("token")
                    .eq("owner_id", ownerId)
                    .maybeSingle();
                if (readError) {
                    return jsonResponse({ error: "Unable to disconnect GitHub", code: "SETTINGS_DELETE_FAILED" }, 500);
                }
                // A missing row is already disconnected; there is nothing to revoke.
                const revocation = row
                    ? await revokeGitHubGrant({
                        clientId: github.clientId,
                        clientSecret: github.clientSecret,
                        token: typeof row.token === "string" ? row.token : "",
                    }, fetcher)
                    : "already-revoked";
                // The user asked to disconnect, so the stored connection is removed
                // even when GitHub could not confirm the revoke.
                const { error: deleteError } = await supabase
                    .from("github_settings")
                    .delete()
                    .eq("owner_id", ownerId);
                if (deleteError) {
                    return jsonResponse({ error: "Unable to disconnect GitHub", code: "SETTINGS_DELETE_FAILED" }, 500);
                }
                return jsonResponse({ revoked: revocation !== "failed" }, 200);
            }

            if (body.action !== "exchange" || typeof body.code !== "string" || !body.code.trim()) {
                return jsonResponse({ error: "Invalid authorization request", code: "INVALID_REQUEST" }, 400);
            }
            const token = await exchangeGitHubAuthorizationCode({
                code: body.code,
                clientId: github.clientId,
                clientSecret: github.clientSecret,
                redirectUri: github.redirectUri,
            }, fetcher);
            const githubUsername = await fetchGitHubUsername(token, fetcher);
            const { error: saveError } = await supabase.from("github_settings").upsert({
                owner_id: userData.user.id,
                token,
                github_username: githubUsername,
            }, { onConflict: "owner_id" });
            if (saveError) {
                return jsonResponse({ error: "Unable to save GitHub connection", code: "SETTINGS_SAVE_FAILED" }, 500);
            }
            return jsonResponse({ github_username: githubUsername }, 200);
        } catch (error) {
            if (error instanceof GitHubOAuthError) {
                return jsonResponse({ error: error.message, code: error.code }, error.status);
            }
            return jsonResponse({ error: "GitHub authorization failed", code: "EXCHANGE_FAILED" }, 500);
        }
    };
}
