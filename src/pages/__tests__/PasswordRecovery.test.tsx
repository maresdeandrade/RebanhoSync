/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Login from "@/pages/Login";
import ForgotPassword from "@/pages/ForgotPassword";
import ResetPassword from "@/pages/ResetPassword";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/lib/supabase";
import {
  capturePasswordRecoveryCallback,
  consumePasswordRecoveryCallback,
} from "@/lib/auth/passwordRecoveryCallback";

const mocks = vi.hoisted(() => ({
  createPasswordRecoveryClient: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  setSession: vi.fn(),
  getUser: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
  useAuth: vi.fn(),
  signInWithPassword: vi.fn(),
}));

vi.mock("@/lib/auth/passwordRecoveryClient", () => ({
  createPasswordRecoveryClient: mocks.createPasswordRecoveryClient,
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: mocks.useAuth }));
vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { signInWithPassword: mocks.signInWithPassword } },
}));

const recoveryAuthClient = {
  auth: {
    resetPasswordForEmail: mocks.resetPasswordForEmail,
    setSession: mocks.setSession,
    getUser: mocks.getUser,
    updateUser: mocks.updateUser,
    signOut: mocks.signOut,
  },
};
const neutralMessage =
  "Se o endereço estiver associado a uma conta, enviaremos instruções para redefinir a senha.";

function renderRoute(path: "/forgot-password" | "/reset-password") {
  return render(
    <MemoryRouter
      initialEntries={[path]}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <Routes>
        <Route path="/login" element={<p>Login</p>} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
      </Routes>
    </MemoryRouter>,
  );
}

function setRecoveryCallback(fragment: string) {
  window.history.replaceState({}, "", `/reset-password${fragment}`);
  capturePasswordRecoveryCallback();
}

beforeEach(() => {
  consumePasswordRecoveryCallback();
  vi.clearAllMocks();
  mocks.createPasswordRecoveryClient.mockReturnValue(recoveryAuthClient);
  mocks.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  mocks.setSession.mockResolvedValue({
    data: {
      session: {
        access_token: "recovery-access-token",
        refresh_token: "recovery-refresh-token",
      },
      user: { id: "synthetic-user-b" },
    },
    error: null,
  });
  mocks.getUser.mockResolvedValue({
    data: { user: { id: "synthetic-user-b" } },
    error: null,
  });
  mocks.updateUser.mockResolvedValue({
    data: { user: { id: "synthetic-user-b" } },
    error: null,
  });
  mocks.signOut.mockResolvedValue({ error: null });
  mocks.useAuth.mockReturnValue({ session: null, activeFarmId: null });
  mocks.signInWithPassword.mockResolvedValue({ data: {}, error: null });
});

afterEach(() => {
  cleanup();
  consumePasswordRecoveryCallback();
  window.history.replaceState({}, "", "/");
});

describe("recuperação de senha", () => {
  it("oferece recuperação na tela de login sem alterar o login existente", () => {
    render(
      <MemoryRouter
        initialEntries={["/login"]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Login />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("link", { name: /esqueci minha senha/i }),
    ).toHaveAttribute("href", "/forgot-password");
    expect(screen.getByRole("button", { name: "Entrar" })).toBeInTheDocument();
  });

  it.each([
    ["Auth aceita e-mail cadastrado", null],
    ["Auth mascara e-mail inexistente", { code: "user_not_found" }],
  ])("mostra resposta neutra quando %s", async (_case, error) => {
    mocks.resetPasswordForEmail.mockResolvedValue({ data: {}, error });
    renderRoute("/forgot-password");

    fireEvent.change(screen.getByLabelText("E-mail"), {
      target: { value: "synthetic-b@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enviar instruções" }));

    expect(await screen.findByText(neutralMessage)).toBeInTheDocument();
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith(
      "synthetic-b@example.test",
      expect.objectContaining({
        redirectTo: `${window.location.origin}/reset-password`,
      }),
    );
  });

  it("não revela se o e-mail existe quando o serviço não está acessível", async () => {
    mocks.resetPasswordForEmail.mockRejectedValue(new Error("offline"));
    renderRoute("/forgot-password");

    fireEvent.change(screen.getByLabelText("E-mail"), {
      target: { value: "synthetic-b@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enviar instruções" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível concluir a solicitação agora. Tente novamente mais tarde.",
    );
    expect(screen.queryByText("offline")).not.toBeInTheDocument();
  });

  it("envia somente uma solicitação quando o formulário sofre submit duplicado", async () => {
    let resolveRequest!: (value: { data: Record<string, unknown>; error: null }) => void;
    mocks.resetPasswordForEmail.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );
    renderRoute("/forgot-password");
    fireEvent.change(screen.getByLabelText("E-mail"), {
      target: { value: "synthetic-b@example.test" },
    });
    const form = screen.getByLabelText("E-mail").closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() =>
      expect(mocks.resetPasswordForEmail).toHaveBeenCalledTimes(1),
    );
    await act(async () => resolveRequest({ data: {}, error: null }));
    expect(await screen.findByText(neutralMessage)).toBeInTheDocument();
  });

  it("valida e consome o callback recovery isoladamente, remove tokens da URL e encerra a sessão temporária", async () => {
    setRecoveryCallback(
      "#access_token=recovery-access-token&refresh_token=recovery-refresh-token&token_type=bearer&type=recovery",
    );
    renderRoute("/reset-password");

    expect(await screen.findByLabelText("Nova senha")).toBeInTheDocument();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      "/reset-password",
    );
    expect(mocks.setSession).toHaveBeenCalledWith({
      access_token: "recovery-access-token",
      refresh_token: "recovery-refresh-token",
    });
    expect(mocks.getUser).toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Nova senha"), {
      target: { value: "NovaSenha123!" },
    });
    fireEvent.change(screen.getByLabelText("Confirmar senha"), {
      target: { value: "NovaSenha123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar nova senha" }));

    expect(
      await screen.findByText(/senha foi alterada sem alterar a sessão atualmente ativa/i),
    ).toBeInTheDocument();
    expect(mocks.updateUser).toHaveBeenCalledWith({ password: "NovaSenha123!" });
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("captura e remove tokens no bootstrap antes de montar a aplicação", async () => {
    window.history.replaceState(
      {},
      "",
      "/reset-password#access_token=bootstrap-access&refresh_token=bootstrap-refresh&type=recovery",
    );

    await import("@/lib/auth/passwordRecoveryBootstrap");

    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      "/reset-password",
    );
    expect(consumePasswordRecoveryCallback()).toEqual({
      accessToken: "bootstrap-access",
      refreshToken: "bootstrap-refresh",
      type: "recovery",
      errorCode: null,
    });
  });

  it.each(["otp_expired", "otp_invalid", "access_denied"])(
    "recusa callback inválido/expirado/reutilizado (%s) sem criar sessão operacional",
    async (errorCode) => {
      setRecoveryCallback(`?error=access_denied&error_code=${errorCode}`);
      renderRoute("/reset-password");

      expect(await screen.findByRole("alert")).toHaveTextContent(
        /link.*inválido ou expirado/i,
      );
      expect(window.location.pathname + window.location.search).toBe(
        "/reset-password",
      );
      expect(mocks.setSession).not.toHaveBeenCalled();
      expect(mocks.updateUser).not.toHaveBeenCalled();
    },
  );

  it("preserva a confirmação se a limpeza local best-effort lançar erro", async () => {
    setRecoveryCallback(
      "#access_token=recovery-access-token&refresh_token=recovery-refresh-token&type=recovery",
    );
    mocks.signOut.mockRejectedValue(new Error("temporary cleanup failed"));
    renderRoute("/reset-password");
    await screen.findByLabelText("Nova senha");
    fireEvent.change(screen.getByLabelText("Nova senha"), {
      target: { value: "NovaSenha123!" },
    });
    fireEvent.change(screen.getByLabelText("Confirmar senha"), {
      target: { value: "NovaSenha123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar nova senha" }));

    expect(
      await screen.findByText(/senha foi alterada sem alterar a sessão atualmente ativa/i),
    ).toBeInTheDocument();
    expect(mocks.updateUser).toHaveBeenCalledOnce();
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it("deduplica submits da redefinição e não chama o cliente operacional", async () => {
    setRecoveryCallback(
      "#access_token=recovery-access-token&refresh_token=recovery-refresh-token&type=recovery",
    );
    renderRoute("/reset-password");
    await screen.findByLabelText("Nova senha");

    let resolveUpdate!: (value: { data: { user: { id: string } }; error: null }) => void;
    mocks.updateUser.mockReturnValue(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    fireEvent.change(screen.getByLabelText("Nova senha"), {
      target: { value: "NovaSenha123!" },
    });
    fireEvent.change(screen.getByLabelText("Confirmar senha"), {
      target: { value: "NovaSenha123!" },
    });
    const form = screen.getByLabelText("Nova senha").closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(mocks.updateUser).toHaveBeenCalledTimes(1));
    await act(async () =>
      resolveUpdate({ data: { user: { id: "synthetic-user-b" } }, error: null }),
    );
    expect(await screen.findByRole("link", { name: /ir para o login/i })).toBeInTheDocument();
    expect(supabase.auth.signInWithPassword).not.toHaveBeenCalled();
  });
});
