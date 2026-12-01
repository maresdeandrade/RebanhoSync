import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  validateEnv: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/env", () => ({
  env: {
    supabaseUrl: "http://127.0.0.1:54321",
    supabasePublishableKey: "local-public-key",
  },
  validateEnv: mocks.validateEnv,
}));

import { createPasswordRecoveryClient } from "@/lib/auth/passwordRecoveryClient";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createClient.mockReturnValue({});
});

describe("cliente Auth temporário de recuperação", () => {
  it("desativa persistência, auto-refresh e callback automático no cliente operacional", () => {
    createPasswordRecoveryClient();

    expect(mocks.validateEnv).toHaveBeenCalledOnce();
    expect(mocks.createClient).toHaveBeenCalledOnce();
    const options = mocks.createClient.mock.calls[0][2] as {
      auth: {
        storageKey: string;
        persistSession: boolean;
        autoRefreshToken: boolean;
        detectSessionInUrl: boolean;
      };
    };
    expect(options.auth).toMatchObject({
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    });
    expect(options.auth.storageKey).toMatch(/^rebanhosync-password-recovery-/);
  });

  it("usa chave de armazenamento diferente para cada fluxo simultâneo", () => {
    createPasswordRecoveryClient();
    createPasswordRecoveryClient();

    const first = mocks.createClient.mock.calls[0][2].auth.storageKey;
    const second = mocks.createClient.mock.calls[1][2].auth.storageKey;
    expect(first).not.toBe(second);
  });
});
