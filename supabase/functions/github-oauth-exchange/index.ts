import { createClient } from "npm:@supabase/supabase-js@2";
import { createGitHubOAuthExchangeHandler } from "./handler.ts";

Deno.serve(createGitHubOAuthExchangeHandler({
    createClient,
    env: (name) => Deno.env.get(name),
}));
