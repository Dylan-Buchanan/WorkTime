import { createClient } from "@supabase/supabase-js";
import { supabaseAuthStorageKey } from "./supabaseAuthStorage";
import { readPublicAppEnv } from "./supabaseEnv";
import { createSupabaseFetch } from "./supabaseFetch";

const { supabaseUrl, supabaseAnonKey } = readPublicAppEnv(import.meta.env);

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    // Every Supabase request — PostgREST pulls/RPCs, auth.getSession and
    // auth.refreshSession — shares the same 20 s limit.
    global: { fetch: createSupabaseFetch((input, init) => fetch(input, init)) },
    auth: {
        storageKey: supabaseAuthStorageKey(supabaseUrl),
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
    },
});
