import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, expect } from "@playwright/test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const supabaseUrl = process.env.PHASE3_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const anonKey =
  process.env.PHASE3_SUPABASE_ANON_KEY ??
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const mailpitApiUrl =
  process.env.PHASE3_MAILPIT_API_URL ?? "http://127.0.0.1:54324";
const appOrigin = process.env.PHASE3_APP_ORIGIN ?? "http://127.0.0.1:8080";
const neutralMessage =
  "Se o endereço estiver associado a uma conta, enviaremos instruções para redefinir a senha.";
const timeout = 20_000;

function assertLoopback(value, name) {
  const url = new URL(value);
  assert(
    ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname),
    `${name} precisa apontar para loopback local.`,
  );
  assert.equal(url.protocol, "http:", `${name} precisa usar HTTP local.`);
  return url;
}

assert(supabaseUrl, "Defina PHASE3_SUPABASE_URL para o Supabase local.");
assert(anonKey, "Defina PHASE3_SUPABASE_ANON_KEY para a chave pública local.");
const apiUrl = assertLoopback(supabaseUrl, "Supabase").toString().replace(/\/$/, "");
const mailpitUrl = assertLoopback(mailpitApiUrl, "Mailpit").toString().replace(/\/$/, "");
const appUrl = assertLoopback(appOrigin, "Aplicação");
assert.equal(appUrl.pathname, "/", "PHASE3_APP_ORIGIN deve informar somente a origem.");

const runId = randomUUID().replaceAll("-", "");
const oldPassword = `OldP3!${randomBytes(10).toString("hex")}`;
const newPassword = `NewP3!${randomBytes(10).toString("hex")}`;
const accountA = {
  email: `phase3-a-${runId}@example.test`,
  password: `A3!${randomBytes(10).toString("hex")}`,
};
const accountB = {
  email: `phase3-b-${runId}@example.test`,
  password: oldPassword,
};
const unknownEmail = `phase3-missing-${runId}@example.test`;
const failedRequestEmail = `phase3-network-${runId}@example.test`;

async function authRequest(pathname, body) {
  const response = await fetch(`${apiUrl}/auth/v1/${pathname}`, {
    method: "POST",
    headers: { apikey: anonKey, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    // Preserve only status/result in the caller; never print Auth response bodies.
  }
  return { response, data };
}

async function createSyntheticAccount(account) {
  const { response, data } = await authRequest("signup", account);
  assert(response.ok, "Auth local não criou a conta sintética.");
  const user = data?.user ?? data;
  assert(user?.id, "Auth local não retornou identidade para a conta sintética.");
  return { id: user.id };
}

async function mailpitMessages() {
  const response = await fetch(`${mailpitUrl}/api/v1/messages`);
  assert(response.ok, "Mailpit local não respondeu à API de mensagens.");
  const data = await response.json();
  return Array.isArray(data.messages) ? data.messages : [];
}

function messageRecipients(message) {
  return (message.To ?? message.to ?? []).map(
    (recipient) => recipient.Address ?? recipient.address ?? recipient.email ?? "",
  );
}

async function messagesFor(email) {
  return (await mailpitMessages()).filter((message) =>
    messageRecipients(message).some(
      (recipient) => recipient.toLowerCase() === email.toLowerCase(),
    ),
  );
}

async function waitForMessage(email) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const messages = await messagesFor(email);
    if (messages.length) return messages[0];
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("A mensagem sintética não chegou ao Mailpit local.");
}

async function recoveryLinkFor(message) {
  const id = message.ID ?? message.Id ?? message.id;
  assert(id, "Mailpit não retornou o identificador da mensagem.");
  const response = await fetch(`${mailpitUrl}/api/v1/message/${encodeURIComponent(id)}`);
  assert(response.ok, "Não foi possível abrir a mensagem sintética no Mailpit.");
  const detail = await response.json();
  const body = detail.HTML ?? detail.html ?? detail.Text ?? detail.text ?? "";
  const candidates = [...body.matchAll(/href=["']([^"']+)["']/gi)].map((match) =>
    new URL(match[1].replaceAll("&amp;", "&")),
  );
  const link = candidates.find((candidate) => candidate.pathname === "/auth/v1/verify");
  assert(link, "O template local não usou o endpoint Auth /verify esperado.");
  assert(link.searchParams.has("token"), "O template local não incluiu o OTP esperado.");
  assert.equal(link.searchParams.get("type"), "recovery");
  const redirectTo = new URL(link.searchParams.get("redirect_to"));
  assert.equal(redirectTo.origin, appUrl.origin);
  assert.equal(redirectTo.pathname, "/reset-password");
  return link.toString();
}

async function startVite() {
  const viteCli = path.join(repoRoot, "node_modules", "vite", "bin", "vite.js");
  assert(existsSync(viteCli), "Vite não está instalado no worktree isolado.");
  const child = spawn(
    process.execPath,
    [viteCli, "--host", appUrl.hostname, "--port", String(appUrl.port || 80), "--strictPort"],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        VITE_SUPABASE_URL: apiUrl,
        VITE_SUPABASE_PUBLISHABLE_KEY: anonKey,
        VITE_SUPABASE_FUNCTIONS_URL: `${apiUrl}/functions/v1`,
      },
      stdio: "ignore",
      windowsHide: true,
    },
  );

  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error("O servidor Vite local encerrou antes de iniciar.");
    try {
      const response = await fetch(appUrl);
      if (response.ok) return child;
    } catch {
      // Wait for Vite to bind its explicitly selected loopback port.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  child.kill();
  throw new Error("O servidor Vite local não ficou pronto dentro do prazo.");
}

async function waitForOperationalUser(page, expectedId) {
  await page.waitForFunction(
    async (id) => {
      const { supabase } = await import("/src/lib/supabase.ts");
      const { data, error } = await supabase.auth.getUser();
      return !error && data.user?.id === id;
    },
    expectedId,
    { timeout },
  );
}

async function operationalSessionSnapshot(page, expectedId, expectedFarmId = null) {
  return page.evaluate(async ({ userId, farmId }) => {
    const { supabase } = await import("/src/lib/supabase.ts");
    const { getActiveFarmId } = await import("/src/lib/storage.ts");
    const [{ data: { session }, error: sessionError }, { data: { user }, error: userError }] =
      await Promise.all([supabase.auth.getSession(), supabase.auth.getUser()]);
    return {
      sessionA: session?.user.id === userId,
      userA: !userError && user?.id === userId,
      sessionPresent: Boolean(session),
      sessionError: Boolean(sessionError),
      authStoragePresent: localStorage.getItem(supabase.auth.storageKey) !== null,
      storageEntryCount: localStorage.length,
      farmMatches: farmId ? getActiveFarmId() === farmId : null,
    };
  }, { userId: expectedId, farmId: expectedFarmId });
}

function ensureCleanCallbackUrl(urlValue) {
  const url = new URL(urlValue);
  assert.equal(url.pathname, "/reset-password");
  assert.equal(url.search, "");
  assert.equal(url.hash, "");
}

// Model an already-owned synthetic store; this harness does not test clean-install migration.
async function seedLocalOwner(page, ownerUserId) {
  const fixtureOwner = await page.evaluate(async (userId) => {
    const { db, LOCAL_OWNERSHIP_KEY } = await import("/src/lib/offline/db.ts");
    await db.open();
    await db.local_ownership.put({
      key: LOCAL_OWNERSHIP_KEY,
      owner_user_id: userId,
      updated_at: new Date().toISOString(),
    });
    return (await db.local_ownership.get(LOCAL_OWNERSHIP_KEY))?.owner_user_id ?? null;
  }, ownerUserId);
  assert.equal(fixtureOwner, ownerUserId);
}

let step = "preflight";
let server;
let browser;
try {
  const health = await fetch(`${apiUrl}/auth/v1/health`);
  assert(health.ok, "Auth local não está saudável.");
  const mailpitHealth = await fetch(`${mailpitUrl}/api/v1/messages`);
  assert(mailpitHealth.ok, "Mailpit local não está saudável.");

  step = "synthetic accounts";
  const userA = await createSyntheticAccount(accountA);
  const userB = await createSyntheticAccount(accountB);
  step = "synthetic account A password grant";
  const accountALogin = await authRequest("token?grant_type=password", accountA);
  assert(accountALogin.response.ok, "Auth local rejeitou a credencial sintética A.");

  step = "local web server";
  server = await startVite();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  await context.route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (
      requestUrl.origin === new URL(apiUrl).origin &&
      requestUrl.pathname === "/rest/v1/user_fazendas"
    ) {
      await route.abort("failed");
      return;
    }
    if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(requestUrl.hostname)) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  const page = await context.newPage();

  step = "operational A page load";
  await page.goto(new URL("/login", appUrl).toString(), { waitUntil: "domcontentloaded", timeout });
  step = "existing A-owned local database fixture";
  await seedLocalOwner(page, userA.id);
  step = "persist synthetic A session through operational client";
  const sessionTokens = {
    access_token: accountALogin.data?.access_token,
    refresh_token: accountALogin.data?.refresh_token,
  };
  assert(sessionTokens.access_token && sessionTokens.refresh_token, "Grant local não retornou os tokens sintéticos esperados.");
  const installedSession = await page.evaluate(async ({ tokens, userId }) => {
    const { supabase } = await import("/src/lib/supabase.ts");
    const { data, error } = await supabase.auth.setSession(tokens);
    return {
      sessionA: !error && data.session?.user.id === userId,
      authStoragePresent: localStorage.getItem(supabase.auth.storageKey) !== null,
    };
  }, { tokens: sessionTokens, userId: userA.id });
  assert.equal(installedSession.sessionA, true, "Cliente operacional não aceitou a sessão sintética A.");
  assert.equal(installedSession.authStoragePresent, true, "Cliente operacional não persistiu a sessão sintética A.");
  step = "operational A session validation";
  await waitForOperationalUser(page, userA.id);
  await page.reload({ waitUntil: "domcontentloaded", timeout });
  await waitForOperationalUser(page, userA.id);
  const afterReloadSnapshot = await operationalSessionSnapshot(page, userA.id);
  console.log(`AFTER_A_RELOAD sessionA=${afterReloadSnapshot.sessionA} userA=${afterReloadSnapshot.userA} storage=${afterReloadSnapshot.authStoragePresent} entries=${afterReloadSnapshot.storageEntryCount}`);
  assert.equal(afterReloadSnapshot.sessionA, true, "Sessão operacional A não sobreviveu ao reload de controle.");
  assert.equal(afterReloadSnapshot.authStoragePresent, true, "Sessão operacional A não está persistida após reload.");
  step = "operational A ownership validation";
  await page.waitForFunction(
    async (expectedId) => {
      const { db, LOCAL_OWNERSHIP_KEY } = await import("/src/lib/offline/db.ts");
      await db.open();
      const ownership = await db.local_ownership.get(LOCAL_OWNERSHIP_KEY);
      return ownership?.owner_user_id === expectedId;
    },
    userA.id,
    { timeout },
  );

  const farmAId = randomUUID();
  const animalAId = randomUUID();
  const operationId = `phase3-${runId}-operation`;
  const transactionId = `phase3-${runId}-transaction`;
  const seeded = await page.evaluate(
    async ({ farmId, animalId, opId, txId }) => {
      const { db, LOCAL_OWNERSHIP_KEY } = await import("/src/lib/offline/db.ts");
      const { setActiveFarmId, getActiveFarmId } = await import("/src/lib/storage.ts");
      await db.open();
      const ownership = await db.local_ownership.get(LOCAL_OWNERSHIP_KEY);
      if (!ownership) throw new Error("ownership fixture absent");
      await db.local_ownership.update(LOCAL_OWNERSHIP_KEY, {
        verified_farms: {
          ...ownership.verified_farms,
          [farmId]: { role: "owner", verified_at: new Date().toISOString() },
        },
      });
      await db.state_animais.put({
        id: animalId,
        fazenda_id: farmId,
        identificacao: "PHASE3-SYNTHETIC-ANIMAL",
      });
      await db.queue_ops.put({
        client_op_id: opId,
        client_tx_id: txId,
        fazenda_id: farmId,
        table: "animais",
        action: "INSERT",
        record: { id: animalId, fazenda_id: farmId, identificacao: "PHASE3-SYNTHETIC-ANIMAL" },
        created_at: new Date().toISOString(),
      });
      setActiveFarmId(farmId);
      return {
        ownerUserId: ownership.owner_user_id,
        activeFarmId: getActiveFarmId(),
        animalId: (await db.state_animais.get(animalId))?.id,
        operationId: (await db.queue_ops.get(opId))?.client_op_id,
      };
    },
    { farmId: farmAId, animalId: animalAId, opId: operationId, txId: transactionId },
  );
  assert.equal(seeded.ownerUserId, userA.id);
  assert.equal(seeded.activeFarmId, farmAId);
  assert.equal(seeded.animalId, animalAId);
  assert.equal(seeded.operationId, operationId);

  step = "unknown-email neutrality";
  await page.goto(new URL("/forgot-password", appUrl).toString(), { waitUntil: "domcontentloaded", timeout });
  const afterForgotRouteSnapshot = await operationalSessionSnapshot(page, userA.id, farmAId);
  console.log(`AFTER_FORGOT_ROUTE sessionA=${afterForgotRouteSnapshot.sessionA} userA=${afterForgotRouteSnapshot.userA} storage=${afterForgotRouteSnapshot.authStoragePresent} farm=${afterForgotRouteSnapshot.farmMatches} entries=${afterForgotRouteSnapshot.storageEntryCount}`);
  await page.getByLabel("E-mail").fill(unknownEmail);
  await page.getByRole("button", { name: "Enviar instruções" }).click();
  await expect(page.getByRole("status")).toHaveText(neutralMessage, { timeout });
  const afterUnknownRequestSnapshot = await operationalSessionSnapshot(page, userA.id, farmAId);
  console.log(`AFTER_UNKNOWN_REQUEST sessionA=${afterUnknownRequestSnapshot.sessionA} userA=${afterUnknownRequestSnapshot.userA} storage=${afterUnknownRequestSnapshot.authStoragePresent} farm=${afterUnknownRequestSnapshot.farmMatches} entries=${afterUnknownRequestSnapshot.storageEntryCount}`);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.equal((await messagesFor(unknownEmail)).length, 0);

  step = "known-email neutrality and Mailpit";
  await page.goto(new URL("/forgot-password", appUrl).toString(), { waitUntil: "domcontentloaded", timeout });
  const beforeKnownRequestSnapshot = await operationalSessionSnapshot(page, userA.id, farmAId);
  console.log(`BEFORE_KNOWN_REQUEST sessionA=${beforeKnownRequestSnapshot.sessionA} userA=${beforeKnownRequestSnapshot.userA} storage=${beforeKnownRequestSnapshot.authStoragePresent} farm=${beforeKnownRequestSnapshot.farmMatches} entries=${beforeKnownRequestSnapshot.storageEntryCount}`);
  await page.getByLabel("E-mail").fill(accountB.email);
  await page.getByRole("button", { name: "Enviar instruções" }).click();
  await expect(page.getByRole("status")).toHaveText(neutralMessage, { timeout });
  const message = await waitForMessage(accountB.email);
  const recoveryLink = await recoveryLinkFor(message);
  const afterKnownRequestSnapshot = await operationalSessionSnapshot(page, userA.id, farmAId);
  console.log(`AFTER_KNOWN_REQUEST sessionA=${afterKnownRequestSnapshot.sessionA} userA=${afterKnownRequestSnapshot.userA} storage=${afterKnownRequestSnapshot.authStoragePresent} farm=${afterKnownRequestSnapshot.farmMatches} entries=${afterKnownRequestSnapshot.storageEntryCount}`);
  const beforeInvalidCallback = afterKnownRequestSnapshot;
  console.log(`BEFORE_INVALID_CALLBACK sessionA=${beforeInvalidCallback.sessionA} sessionPresent=${beforeInvalidCallback.sessionPresent} authStoragePresent=${beforeInvalidCallback.authStoragePresent} farm=${beforeInvalidCallback.farmMatches}`);

  step = "invalid-link handling";
  const invalidLink = new URL(recoveryLink);
  invalidLink.searchParams.set("token", `invalid-${runId}`);
  await page.goto(invalidLink.toString(), { waitUntil: "domcontentloaded", timeout });
  await page.waitForURL((url) => url.pathname === "/reset-password", { timeout });
  await expect(page.getByRole("alert")).toContainText(/link.*inválido ou expirado/i, {
    timeout,
  });
  ensureCleanCallbackUrl(page.url());
  const afterInvalidCallback = await operationalSessionSnapshot(page, userA.id, farmAId);
  console.log(`AFTER_INVALID_CALLBACK sessionA=${afterInvalidCallback.sessionA} sessionPresent=${afterInvalidCallback.sessionPresent} userA=${afterInvalidCallback.userA} sessionError=${afterInvalidCallback.sessionError} authStoragePresent=${afterInvalidCallback.authStoragePresent} farm=${afterInvalidCallback.farmMatches}`);

  step = "valid recovery callback navigation";
  await page.goto(recoveryLink, { waitUntil: "domcontentloaded", timeout });
  step = "valid recovery callback form";
  try {
    await expect(page.getByLabel("Nova senha")).toBeVisible({ timeout });
  } catch (error) {
    const alerts = await page.getByRole("alert").allTextContents().catch(() => []);
    console.error(`RECOVERY_UI_ALERTS=${alerts.join("|").slice(0, 200) || "none"}`);
    throw error;
  }
  ensureCleanCallbackUrl(page.url());
  step = "operational A session before password update";
  const beforePasswordUpdate = await page.evaluate(async ({ userAId, userBId, farmId }) => {
    const { supabase } = await import("/src/lib/supabase.ts");
    const { getActiveFarmId } = await import("/src/lib/storage.ts");
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    return {
      sessionA: session?.user.id === userAId,
      sessionB: session?.user.id === userBId,
      sessionPresent: Boolean(session),
      userA: !userError && user?.id === userAId,
      userB: !userError && user?.id === userBId,
      sessionError: Boolean(sessionError),
      farm: getActiveFarmId() === farmId,
    };
  }, { userAId: userA.id, userBId: userB.id, farmId: farmAId });
  console.log(`BEFORE_UPDATE sessionA=${beforePasswordUpdate.sessionA} sessionB=${beforePasswordUpdate.sessionB} sessionPresent=${beforePasswordUpdate.sessionPresent} userA=${beforePasswordUpdate.userA} userB=${beforePasswordUpdate.userB} sessionError=${beforePasswordUpdate.sessionError} farm=${beforePasswordUpdate.farm}`);
  step = "recovery password submission";
  await page.getByLabel("Nova senha").fill(newPassword);
  await page.getByLabel("Confirmar senha").fill(newPassword);
  await page.getByRole("button", { name: "Salvar nova senha" }).click();
  step = "recovery password success confirmation";
  try {
    await expect(page.getByText(
      /senha foi alterada sem alterar a sessão atualmente ativa/i,
    )).toBeVisible({ timeout });
  } catch (error) {
    const alerts = await page.getByRole("alert").allTextContents().catch(() => []);
    const statuses = await page.getByRole("status").allTextContents().catch(() => []);
    const [oldAttempt, newAttempt] = await Promise.all([
      authRequest("token?grant_type=password", { email: accountB.email, password: oldPassword }),
      authRequest("token?grant_type=password", { email: accountB.email, password: newPassword }),
    ]);
    console.error(`RECOVERY_CONFIRMATION alerts=${alerts.join("|").slice(0, 160) || "none"} statuses=${statuses.join("|").slice(0, 160) || "none"} oldAccepted=${oldAttempt.response.ok} newAccepted=${newAttempt.response.ok}`);
    throw error;
  }
  step = "callback URL scrub after password update";
  ensureCleanCallbackUrl(page.url());

  step = "A session and offline state preservation";
  const afterRecovery = await page.evaluate(async ({ userAId, userBId, farmId, animalId, opId }) => {
    const { supabase } = await import("/src/lib/supabase.ts");
    const { db, LOCAL_OWNERSHIP_KEY } = await import("/src/lib/offline/db.ts");
    const { getActiveFarmId } = await import("/src/lib/storage.ts");
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    const { data, error } = await supabase.auth.getUser();
    const ownership = await db.local_ownership.get(LOCAL_OWNERSHIP_KEY);
    const animal = await db.state_animais.get(animalId);
    const operation = await db.queue_ops.get(opId);
    return {
      userId: error ? null : data.user?.id ?? null,
      sessionA: session?.user.id === userAId,
      sessionB: session?.user.id === userBId,
      sessionPresent: Boolean(session),
      sessionError: Boolean(sessionError),
      ownerUserId: ownership?.owner_user_id ?? null,
      verifiedFarmRole: ownership?.verified_farms?.[farmId]?.role ?? null,
      activeFarmId: getActiveFarmId(),
      animalExists: Boolean(animal),
      animalIdentification: animal?.identificacao ?? null,
      operationExists: Boolean(operation),
      operationFarmId: operation?.fazenda_id ?? null,
      operationTable: operation?.table ?? null,
      operationAction: operation?.action ?? null,
      operationRecord: operation?.record ?? null,
      recoveryStorageKeys: Object.keys(localStorage).filter((key) =>
        key.startsWith("rebanhosync-password-recovery-"),
      ).length,
      callbackUrl: `${location.pathname}${location.search}${location.hash}`,
      expectedFarmId: farmId,
    };
  }, { userAId: userA.id, userBId: userB.id, farmId: farmAId, animalId: animalAId, opId: operationId });
  console.log(`PRESERVATION sessionA=${afterRecovery.sessionA} sessionB=${afterRecovery.sessionB} sessionPresent=${afterRecovery.sessionPresent} userA=${afterRecovery.userId === userA.id} ownerA=${afterRecovery.ownerUserId === userA.id} farm=${afterRecovery.activeFarmId === farmAId} animal=${afterRecovery.animalExists} queue=${afterRecovery.operationExists} recoveryStorageEmpty=${afterRecovery.recoveryStorageKeys === 0} urlClean=${afterRecovery.callbackUrl === "/reset-password"}`);
  assert.equal(afterRecovery.userId, userA.id);
  assert.equal(afterRecovery.sessionA, true);
  assert.equal(afterRecovery.sessionB, false);
  assert.equal(afterRecovery.sessionPresent, true);
  assert.equal(afterRecovery.ownerUserId, userA.id);
  assert.equal(afterRecovery.verifiedFarmRole, "owner");
  assert.equal(afterRecovery.activeFarmId, farmAId);
  assert.equal(afterRecovery.expectedFarmId, farmAId);
  assert.equal(afterRecovery.animalExists, true);
  assert.equal(afterRecovery.animalIdentification, "PHASE3-SYNTHETIC-ANIMAL");
  assert.equal(afterRecovery.operationExists, true);
  assert.equal(afterRecovery.operationFarmId, farmAId);
  assert.equal(afterRecovery.operationTable, "animais");
  assert.equal(afterRecovery.operationAction, "INSERT");
  assert.deepEqual(afterRecovery.operationRecord, {
    id: animalAId,
    fazenda_id: farmAId,
    identificacao: "PHASE3-SYNTHETIC-ANIMAL",
  });
  assert.equal(afterRecovery.recoveryStorageKeys, 0);
  assert.equal(afterRecovery.callbackUrl, "/reset-password");

  step = "reused-link handling";
  await page.goto(recoveryLink, { waitUntil: "domcontentloaded", timeout });
  await page.waitForURL((url) => url.pathname === "/reset-password", { timeout });
  await expect(page.getByRole("alert")).toContainText(/link.*inválido ou expirado/i, {
    timeout,
  });
  ensureCleanCallbackUrl(page.url());

  step = "network failure handling";
  const networkPage = await context.newPage();
  await networkPage.route("**/auth/v1/recover**", (route) => route.abort("failed"));
  await networkPage.goto(new URL("/forgot-password", appUrl).toString(), { waitUntil: "domcontentloaded", timeout });
  await networkPage.getByLabel("E-mail").fill(failedRequestEmail);
  await networkPage.getByRole("button", { name: "Enviar instruções" }).click();
  await expect(networkPage.getByRole("alert")).toHaveText(
    "Não foi possível concluir a solicitação agora. Tente novamente mais tarde.",
    { timeout },
  );

  step = "old/new password verification";
  const oldAttempt = await authRequest("token?grant_type=password", {
    email: accountB.email,
    password: oldPassword,
  });
  assert.equal(oldAttempt.response.ok, false, "A senha antiga ainda autentica no Auth local.");
  const newAttempt = await authRequest("token?grant_type=password", {
    email: accountB.email,
    password: newPassword,
  });
  assert(newAttempt.response.ok, "A nova senha não autentica no Auth local.");

  step = "B login and A local ownership isolation";
  const state = await context.storageState({ indexedDB: true });
  for (const origin of state.origins) {
    origin.localStorage = origin.localStorage.filter(({ name }) => !name.startsWith("sb-"));
  }
  const bContext = await browser.newContext({ storageState: state });
  await bContext.route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(requestUrl.hostname)) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  const bPage = await bContext.newPage();
  await bPage.goto(new URL("/login", appUrl).toString(), { waitUntil: "domcontentloaded", timeout });
  await bPage.getByLabel("E-mail").fill(accountB.email);
  await bPage.getByLabel("Senha").fill(newPassword);
  await bPage.getByRole("button", { name: "Entrar" }).click();
  await bPage.waitForFunction(
    async (expectedId) => {
      const { supabase } = await import("/src/lib/supabase.ts");
      const { data, error } = await supabase.auth.getUser();
      return !error && data.user?.id === expectedId;
    },
    userB.id,
    { timeout },
  );
  const deniedOwnership = await bPage.evaluate(
    async ({ userId, animalId, opId }) => {
      const { db, LOCAL_OWNERSHIP_KEY } = await import("/src/lib/offline/db.ts");
      const { requireLocalOwnership } = await import("/src/lib/offline/ownership.ts");
      await db.open();
      try {
        await requireLocalOwnership(userId);
        return { status: "OWNED" };
      } catch (error) {
        const ownership = await db.local_ownership.get(LOCAL_OWNERSHIP_KEY);
        return {
          status: error?.decision?.status ?? "UNKNOWN_ERROR",
          ownerUserId: ownership?.owner_user_id ?? null,
          animalExists: Boolean(await db.state_animais.get(animalId)),
          operationExists: Boolean(await db.queue_ops.get(opId)),
        };
      }
    },
    { userId: userB.id, animalId: animalAId, opId: operationId },
  );
  assert.equal(deniedOwnership.status, "MISMATCH");
  assert.equal(deniedOwnership.ownerUserId, userA.id);
  assert.equal(deniedOwnership.animalExists, true);
  assert.equal(deniedOwnership.operationExists, true);
  await bPage.goto(new URL("/home", appUrl).toString());
  await bPage.waitForURL((url) => url.pathname === "/login", { timeout });

  step = "B login from a clean operational context";
  const cleanBContext = await browser.newContext();
  await cleanBContext.route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(requestUrl.hostname)) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  const cleanBPage = await cleanBContext.newPage();
  await cleanBPage.goto(new URL("/login", appUrl).toString(), { waitUntil: "domcontentloaded", timeout });
  step = "public recovery routes without an operational session";
  await cleanBPage.goto(new URL("/forgot-password", appUrl).toString());
  await expect(cleanBPage.getByRole("heading", { name: "Recuperar senha" })).toBeVisible();
  await cleanBPage.goto(new URL("/reset-password?error=access_denied&error_code=otp_invalid", appUrl).toString());
  await expect(cleanBPage.getByRole("alert")).toHaveText(/O link de recuperação é inválido ou expirado/);
  await cleanBPage.goto(new URL("/login", appUrl).toString());
  step = "clean B-owned local database fixture";
  await seedLocalOwner(cleanBPage, userB.id);
  await cleanBPage.getByLabel("E-mail").fill(accountB.email);
  await cleanBPage.getByLabel("Senha").fill(newPassword);
  await cleanBPage.getByRole("button", { name: "Entrar" }).click();
  await waitForOperationalUser(cleanBPage, userB.id);

  console.log("PASS: request response was neutral for a missing address and a registered synthetic account.");
  console.log("PASS: local Mailpit link used Auth /verify token flow and returned to /reset-password.");
  console.log("PASS: invalid and reused links were rejected; recovery callback tokens were scrubbed.");
  console.log("PASS: password update succeeded; old password rejected, new password accepted and used for UI login.");
  console.log("PASS: recovery left A's operational session, local ownership, active farm, animal and queued operation unchanged.");
  console.log("PASS: B's operational login was denied access to the copied local A-owned data (MISMATCH); clean B login succeeded.");
  console.log("PASS: simulated network failure returned a generic message; no destructive cleanup or reset was run.");
} catch (error) {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  console.error(`FAIL: local integration stopped at step '${step}' (${errorName}); details redacted.`);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill();
    await Promise.race([
      new Promise((resolve) => server.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 3_000)),
    ]);
  }
}
