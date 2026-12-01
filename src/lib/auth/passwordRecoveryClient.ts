import { createClient } from "@supabase/supabase-js";

import { env, validateEnv } from "@/lib/env";

function createRecoveryStorageKey(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const nonce = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `rebanhosync-password-recovery-${nonce}`;
}

/**
 * A recovery client must never share the operational client's session storage,
 * URL callback detection, refresh lifecycle, or cross-tab auth channel.
 */
export function createPasswordRecoveryClient() {
  validateEnv();

  return createClient(env.supabaseUrl, env.supabasePublishableKey, {
    auth: {
      storageKey: createRecoveryStorageKey(),
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
