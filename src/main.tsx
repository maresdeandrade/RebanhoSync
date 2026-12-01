import { createRoot } from "react-dom/client";
// DS §3.1 — Inter variable font (offline-safe, via @fontsource-variable/inter)
import "@fontsource-variable/inter";
import "./globals.css";
import "./lib/auth/passwordRecoveryBootstrap";
import App from "./App.tsx";
import { AuthProvider } from "@/hooks/useAuth";
import { Toaster as SonnerToaster } from "@/components/ui/sonner";
import { Toaster as AppToaster } from "@/components/ui/toaster";
import { Analytics } from "@vercel/analytics/react";

if (import.meta.env.DEV) {
  void import("@/lib/testFarm/devConsole").then(({ installTestFarmDevConsole }) => {
    installTestFarmDevConsole();
  });
}

createRoot(document.getElementById("root")!).render(
  <AuthProvider>
    <App />
    <AppToaster />
    <SonnerToaster />
    <Analytics />
  </AuthProvider>,
);
