import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { consumePasswordRecoveryCallback } from "@/lib/auth/passwordRecoveryCallback";
import { createPasswordRecoveryClient } from "@/lib/auth/passwordRecoveryClient";

const INVALID_LINK_MESSAGE =
  "O link de recuperação é inválido ou expirado. Solicite um novo link.";
const VERIFICATION_ERROR_MESSAGE =
  "Não foi possível validar o link agora. Confira sua conexão e solicite um novo link se necessário.";
const UPDATE_ERROR_MESSAGE =
  "Não foi possível atualizar a senha agora. Tente novamente ou solicite um novo link.";

type RecoveryStage = "verifying" | "ready" | "invalid" | "verification-error" | "success";

function isNetworkFailure(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; status?: unknown };
  return (
    candidate.name === "AuthRetryableFetchError" ||
    candidate.status === 0 ||
    candidate.status === 503
  );
}

async function clearTemporarySession(
  client: ReturnType<typeof createPasswordRecoveryClient>,
) {
  try {
    await client.auth.signOut({ scope: "local" });
  } catch {
    // A falha de limpeza não deve ocultar o resultado da operação Auth.
  }
}

const ResetPassword = () => {
  const client = useMemo(() => createPasswordRecoveryClient(), []);
  const callbackRef = useRef<ReturnType<typeof consumePasswordRecoveryCallback>>(null);
  const verificationStarted = useRef(false);
  const submissionStarted = useRef(false);
  const [stage, setStage] = useState<RecoveryStage>("verifying");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (verificationStarted.current) return;
    verificationStarted.current = true;

    const callback = consumePasswordRecoveryCallback();
    callbackRef.current = callback;
    if (
      !callback ||
      callback.errorCode ||
      callback.type !== "recovery" ||
      !callback.accessToken ||
      !callback.refreshToken
    ) {
      setStage("invalid");
      return;
    }

    void (async () => {
      try {
        const { data, error: sessionError } = await client.auth.setSession({
          access_token: callback.accessToken!,
          refresh_token: callback.refreshToken!,
        });
        if (sessionError || !data.session) {
          await clearTemporarySession(client);
          setStage(isNetworkFailure(sessionError) ? "verification-error" : "invalid");
          return;
        }

        const { data: userData, error: userError } = await client.auth.getUser(
          data.session.access_token,
        );
        if (userError || !userData.user) {
          await clearTemporarySession(client);
          setStage(isNetworkFailure(userError) ? "verification-error" : "invalid");
          return;
        }

        setStage("ready");
      } catch (verificationError) {
        await clearTemporarySession(client);
        setStage(
          isNetworkFailure(verificationError) ? "verification-error" : "invalid",
        );
      }
    })();
  }, [client]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submissionStarted.current) return;
    setError(null);

    if (password.length < 6) {
      setError("A senha deve ter pelo menos 6 caracteres.");
      return;
    }
    if (password !== confirmation) {
      setError("As senhas não coincidem.");
      return;
    }

    submissionStarted.current = true;
    setIsSubmitting(true);
    try {
      const { error: updateError } = await client.auth.updateUser({ password });
      if (updateError) {
        setError(UPDATE_ERROR_MESSAGE);
        return;
      }

      await clearTemporarySession(client);
      callbackRef.current = null;
      setPassword("");
      setConfirmation("");
      setStage("success");
    } catch {
      setError(UPDATE_ERROR_MESSAGE);
    } finally {
      submissionStarted.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <CardTitle className="text-2xl font-bold">Redefinir senha</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {stage === "verifying" && (
            <p role="status" className="text-sm text-muted-foreground">
              Validando o link de recuperação...
            </p>
          )}
          {stage === "verification-error" && (
            <div className="space-y-3">
              <p role="alert" className="text-sm text-destructive">
                {VERIFICATION_ERROR_MESSAGE}
              </p>
              <Link to="/forgot-password" className="text-sm text-primary hover:underline">
                Solicitar outro link
              </Link>
            </div>
          )}
          {stage === "invalid" && (
            <div className="space-y-3">
              <p role="alert" className="text-sm text-destructive">
                {INVALID_LINK_MESSAGE}
              </p>
              <Link to="/forgot-password" className="text-sm text-primary hover:underline">
                Solicitar outro link
              </Link>
            </div>
          )}
          {stage === "ready" && (
            <form onSubmit={onSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="new-password">Nova senha</Label>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={isSubmitting}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirmar senha</Label>
                <Input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                  disabled={isSubmitting}
                />
              </div>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" className="w-full" disabled={isSubmitting}>
                {isSubmitting ? "Salvando..." : "Salvar nova senha"}
              </Button>
            </form>
          )}
          {stage === "success" && (
            <div className="space-y-4 text-center">
              <p role="status" className="text-sm text-muted-foreground">
                A senha foi alterada sem alterar a sessão atualmente ativa neste navegador.
              </p>
              <Link to="/login" className="text-sm text-primary hover:underline">
                Ir para o login
              </Link>
            </div>
          )}
        </CardContent>
      </Card>
    </main>
  );
};

export default ResetPassword;
