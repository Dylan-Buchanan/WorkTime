import { createClient } from "@supabase/supabase-js";
import { supabaseAuthStorageKey } from "./supabaseAuthStorage";
import { readPublicAppEnv } from "./supabaseEnv";
import { createSupabaseFetch } from "./supabaseFetch";

const { supabaseUrl, supabaseAnonKey } = readPublicAppEnv(import.meta.env);

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    // Every Supabase request — PostgREST pulls/RPCs, auth.getSession and
    // auth.refreshSession — gets a 20 s limit; an Edge Function call under
    // `/functions/v1/` gets 2 minutes instead (user decision 2026-12-01).
    global: { fetch: createSupabaseFetch((input, init) => fetch(input, init)) },
    auth: {
        storageKey: supabaseAuthStorageKey(supabaseUrl),
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
    },
});
