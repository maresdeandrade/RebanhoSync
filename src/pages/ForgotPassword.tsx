import { useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createPasswordRecoveryClient } from "@/lib/auth/passwordRecoveryClient";

const NEUTRAL_MESSAGE =
  "Se o endereço estiver associado a uma conta, enviaremos instruções para redefinir a senha.";
const REQUEST_ERROR =
  "Não foi possível concluir a solicitação agora. Tente novamente mais tarde.";

const ForgotPassword = () => {
  const client = useMemo(() => createPasswordRecoveryClient(), []);
  const submitting = useRef(false);
  const [email, setEmail] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;

    submitting.current = true;
    setIsSubmitting(true);
    setError(null);

    try {
      const redirectTo = new URL("/reset-password", window.location.origin).toString();
      const { error: requestError } = await client.auth.resetPasswordForEmail(
        email.trim(),
        { redirectTo },
      );

      if (requestError && requestError.code !== "user_not_found") {
        setError(REQUEST_ERROR);
        return;
      }

      setIsSubmitted(true);
    } catch {
      setError(REQUEST_ERROR);
    } finally {
      submitting.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <CardTitle className="text-2xl font-bold">Recuperar senha</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {isSubmitted ? (
            <div className="space-y-4 text-center">
              <p role="status" className="text-sm text-muted-foreground">
                {NEUTRAL_MESSAGE}
              </p>
              <Link to="/login" className="text-sm text-primary hover:underline">
                Voltar para entrar
              </Link>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                Informe seu e-mail. Se houver uma conta associada, enviaremos um link
                para criar uma nova senha.
              </p>
              <form onSubmit={onSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="recovery-email">E-mail</Label>
                  <Input
                    id="recovery-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    disabled={isSubmitting}
                  />
                </div>
                {error && (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )}
                <Button type="submit" className="w-full" disabled={isSubmitting}>
                  {isSubmitting ? "Enviando..." : "Enviar instruções"}
                </Button>
              </form>
              <div className="text-center text-sm">
                <Link to="/login" className="text-primary hover:underline">
                  Voltar para entrar
                </Link>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
};

export default ForgotPassword;
