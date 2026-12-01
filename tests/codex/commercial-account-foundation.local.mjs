// Integração local opt-in: PostgreSQL descartável, sem rede, sem volumes e com recovery registrado.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beginV3Run, localContext, recoverV3Runs } from "./helpers/v3-run-registry.mjs";
import { cleanupV3Http, requireLocalImages } from "./helpers/v3-http-cleanup.mjs";

const image = "public.ecr.aws/supabase/postgres:17.6.1.167";
const label = "rebanhosync.v3.sql.run";
const containerIdPattern = /^[a-f0-9]{64}$/;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function expectError(operation, pattern, message) {
  let error;
  try {
    operation();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `${message}: a operação deveria falhar`);
  assert.match(error.message, pattern, `${message}: erro inesperado`);
  return error;
}

function createDockerClient() {
  const cleanEnv = { ...process.env };
  delete cleanEnv.DOCKER_HOST;
  delete cleanEnv.DOCKER_CONTEXT;
  const raw = (args) => execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30000,
    windowsHide: true,
    env: cleanEnv,
  }).trim();
  const local = localContext((args) => raw(args));
  const docker = (args) => raw(["--host", local.endpoint, ...args]);
  return { docker, cleanEnv, endpoint: local.endpoint, fingerprint: local.fingerprint };
}

function createSqlClient({ dockerHost, container, owner, cleanEnv }) {
  const args = ["--host", dockerHost, "exec", "-i", container,
    "psql", "-XqAt", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"];

  function sql(text) {
    owner.dependency(1);
    try {
      const output = execFileSync("docker", args, {
        input: text,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 60000,
        windowsHide: true,
        env: cleanEnv,
      });
      owner.dependency(-1);
      return output.trim();
    } catch (error) {
      if (error.killed || error.signal) {
        owner.uncertain(true);
      } else {
        owner.dependency(-1);
      }
      throw new Error(`${error.stderr ?? ""}${error.stdout ?? ""}${error.message}`);
    }
  }

  function sqlAsync(text) {
    owner.dependency(1);
    return new Promise((resolve, reject) => {
      const child = spawn("docker", args, {
        env: cleanEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      let processSettled = false;
      child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
      child.once("error", (error) => {
        if (processSettled) return;
        processSettled = true;
        owner.dependency(-1);
        reject(error);
      });
      child.once("close", (code, signal) => {
        if (processSettled) return;
        processSettled = true;
        if (signal) {
          owner.uncertain(true);
          reject(new Error(`psql_interrupted:${signal}:${stderr}`));
          return;
        }
        owner.dependency(-1);
        if (code !== 0) {
          reject(new Error(`${stderr}${stdout}psql_exit_${code}`));
          return;
        }
        resolve(stdout.trim());
      });
      child.stdin.end(text);
    });
  }

  return { sql, sqlAsync };
}

function runAs(sqlClient, actor, statement) {
  assert.match(actor, /^[0-9a-f-]{36}$/i, "UUID fixture esperado");
  return sqlClient.sql(`begin;
set local role authenticated;
set local request.jwt.claim.sub = '${actor}';
set local request.jwt.claim.role = 'authenticated';
${statement}
commit;`);
}

function runAsAsync(sqlClient, actor, statement) {
  assert.match(actor, /^[0-9a-f-]{36}$/i, "UUID fixture esperado");
  return sqlClient.sqlAsync(`begin;
set local role authenticated;
set local request.jwt.claim.sub = '${actor}';
set local request.jwt.claim.role = 'authenticated';
${statement}
commit;`);
}

function scalar(output) {
  return output.split(/\r?\n/).filter(Boolean).at(-1);
}

function newFixture() {
  const ids = Object.fromEntries([
    "payer1", "payer2", "payer3", "recipient", "outsider",
    "ownerA", "ownerA2", "managerA", "cowboyA", "ownerB",
    "ownerRace", "ownerRace2",
  ].map((key) => [key, randomUUID()]));
  for (const key of ["farmA", "farmB", "farmRace"]) ids[key] = randomUUID();
  return ids;
}

function fixtureSql(ids) {
  const users = Object.values(ids)
    .filter((id, index, values) => values.indexOf(id) === index)
    .map((id) => `('${id}')`).join(",");
  const farms = ["farmA", "farmB", "farmRace"].map((key) =>
    `('${ids[key]}', 'Farm ${key}')`).join(",");
  const memberships = [
    ["ownerA", "farmA", "owner"], ["ownerA2", "farmA", "owner"],
    ["managerA", "farmA", "manager"], ["cowboyA", "farmA", "cowboy"],
    ["ownerB", "farmB", "owner"], ["ownerRace", "farmRace", "owner"],
    ["ownerRace2", "farmRace", "owner"],
  ].map(([user, farm, role]) =>
    `('${ids[user]}', '${ids[farm]}', '${role}')`).join(",");
  const animals = [
    ["farmA", "A-active", "ativo", null],
    ["farmA", "A-sold", "vendido", null],
    ["farmA", "A-dead", "morto", null],
    ["farmA", "A-soft-deleted", "ativo", "clock_timestamp()"],
    ["farmB", "B-active-1", "ativo", null],
    ["farmB", "B-active-2", "ativo", null],
    ["farmRace", "R-active", "ativo", null],
  ].map(([farm, identification, status, deletedAt]) =>
    `('${randomUUID()}', '${ids[farm]}', '${identification}', 'F', '${status}', ${deletedAt ?? "null"})`).join(",");

  return `insert into auth.users(id) values ${users};
insert into public.fazendas(id, nome) values ${farms};
insert into public.user_fazendas(user_id, fazenda_id, role) values ${memberships};
insert into public.animais(id, fazenda_id, identificacao, sexo, status, deleted_at) values ${animals};`;
}

function assertCommercialTablePrivileges(sqlClient) {
  const result = scalar(sqlClient.sql(`
select bool_and(
  has_table_privilege('authenticated', format('public.%I', table_name), 'SELECT')
  and not has_table_privilege('authenticated', format('public.%I', table_name), 'INSERT,UPDATE,DELETE')
  and not has_table_privilege('anon', format('public.%I', table_name), 'SELECT,INSERT,UPDATE,DELETE')
  and exists (
    select 1 from pg_policies p
    where p.schemaname = 'public' and p.tablename = table_name
      and p.cmd in ('ALL', 'SELECT')
      and p.roles @> array['authenticated']::name[]
  )
  and exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = table_name and c.relrowsecurity
  )
)::text
from unnest(array['commercial_accounts', 'commercial_account_farm_links']) as tables(table_name);`));
  assert.equal(result, "true", "ACL das tabelas comerciais deve limitar acesso a SELECT autenticado com RLS");
}

async function authenticateAndTest(sqlClient, ids) {
  const { sql } = sqlClient;
  const account1 = scalar(runAs(sqlClient, ids.payer1,
    "select public.create_commercial_account('  Conta Alfa  ');"));
  const account2 = scalar(runAs(sqlClient, ids.payer2,
    "select public.create_commercial_account('Conta Beta');"));
  const account3 = scalar(runAs(sqlClient, ids.payer3,
    "select public.create_commercial_account('Conta Gama');"));
  assert.match(account1, /^[0-9a-f-]{36}$/i);

  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select count(*) from public.commercial_account_farm_links where commercial_account_id = '${account1}';`)), "0",
  "criar conta não vincula automaticamente fazendas");
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "0");
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select name from public.commercial_accounts where id = '${account1}';`)), "Conta Alfa");
  assert.equal(scalar(runAs(sqlClient, ids.ownerA,
    `select count(*) from public.commercial_accounts where id = '${account1}';`)), "0",
  "membership de fazenda não concede leitura da responsabilidade financeira");
  assert.equal(scalar(runAs(sqlClient, ids.outsider,
    `select count(*) from public.commercial_accounts where id = '${account1}';`)), "0");
  expectError(() => runAs(sqlClient, ids.outsider,
    `select public.get_commercial_account_active_animal_count('${account1}');`),
  /COMMERCIAL_ACCOUNT_FORBIDDEN/, "outsider não consulta agregação financeira");
  expectError(() => runAs(sqlClient, ids.payer1,
    `insert into public.commercial_accounts(name, financial_responsible_user_id) values ('spoof', '${ids.outsider}');`),
  /permission denied|42501/i, "escrita direta não pode falsificar responsável");
  expectError(() => runAs(sqlClient, ids.payer1,
    `insert into public.commercial_account_farm_links(commercial_account_id, fazenda_id) values ('${account1}', '${ids.farmA}');`),
  /permission denied|42501/i, "escrita direta não pode criar vínculo");
  expectError(() => runAs(sqlClient, ids.payer1,
    "select public.create_commercial_account('   ');"), /COMMERCIAL_ACCOUNT_NAME_INVALID/,
  "nome vazio é recusado");

  const pendingA = scalar(runAs(sqlClient, ids.payer1,
    `select public.request_commercial_farm_link('${account1}', '${ids.farmA}');`));
  const replayPendingA = scalar(runAs(sqlClient, ids.payer1,
    `select public.request_commercial_farm_link('${account1}', '${ids.farmA}');`));
  assert.equal(replayPendingA, pendingA, "repetição de pedido pendente é idempotente");
  assert.equal(scalar(runAs(sqlClient, ids.ownerA,
    `select status from public.commercial_account_farm_links where id = '${pendingA}';`)), "pending",
  "proprietário vê pedido explícito da própria fazenda");
  assert.equal(scalar(runAs(sqlClient, ids.outsider,
    `select count(*) from public.commercial_account_farm_links where id = '${pendingA}';`)), "0");
  expectError(() => runAs(sqlClient, ids.managerA,
    `select public.approve_commercial_farm_link('${pendingA}');`),
  /COMMERCIAL_FARM_OWNER_REQUIRED/, "manager não pode aprovar vínculo comercial");
  expectError(() => runAs(sqlClient, ids.payer1,
    `select public.approve_commercial_farm_link('${pendingA}');`),
  /COMMERCIAL_FARM_OWNER_REQUIRED/, "responsável financeiro não substitui aprovação operacional");
  runAs(sqlClient, ids.ownerA2, `select public.approve_commercial_farm_link('${pendingA}');`);
  runAs(sqlClient, ids.payer1,
    `select public.request_commercial_farm_link('${account1}', '${ids.farmA}');`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select count(*) from public.commercial_account_farm_links where fazenda_id = '${ids.farmA}' and status = 'active';`)), "1",
  "replay de pedido ativo não duplica o vínculo");
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select count(*) from public.animais where fazenda_id = '${ids.farmA}';`)), "0",
  "vínculo comercial não amplia acesso a registros de animais");

  const pendingB = scalar(runAs(sqlClient, ids.payer1,
    `select public.request_commercial_farm_link('${account1}', '${ids.farmB}');`));
  runAs(sqlClient, ids.ownerB, `select public.approve_commercial_farm_link('${pendingB}');`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "3",
  "contagem soma apenas animais ativos e não excluídos das duas fazendas");
  assert.equal(scalar(runAs(sqlClient, ids.ownerA,
    `select count(*) from public.commercial_account_farm_links where commercial_account_id = '${account1}' and status = 'active';`)), "1",
  "proprietário só lê a relação, não dados da outra fazenda");
  expectError(() => runAs(sqlClient, ids.ownerA,
    `select public.get_commercial_account_active_animal_count('${account1}');`),
  /COMMERCIAL_ACCOUNT_FORBIDDEN/, "proprietário operacional não recebe agregação financeira");

  sql(`update public.fazendas set deleted_at = clock_timestamp() where id = '${ids.farmB}';`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "1",
  "fazenda excluída não contribui para quantidade faturável");
  sql(`update public.fazendas set deleted_at = null where id = '${ids.farmB}';`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "3");

  runAs(sqlClient, ids.ownerB, `select public.end_commercial_farm_link('${pendingB}');`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "1",
  "proprietário pode encerrar o vínculo e retirar consentimento");
  expectError(() => runAs(sqlClient, ids.outsider,
    `select public.end_commercial_farm_link('${pendingA}');`),
  /COMMERCIAL_LINK_FORBIDDEN/, "outsider não pode encerrar vínculo");
  const reactivatedB = scalar(runAs(sqlClient, ids.payer1,
    `select public.request_commercial_farm_link('${account1}', '${ids.farmB}');`));
  assert.notEqual(reactivatedB, pendingB, "reativação preserva o registro histórico anterior");
  runAs(sqlClient, ids.ownerB, `select public.approve_commercial_farm_link('${reactivatedB}');`);
  runAs(sqlClient, ids.payer1, `select public.end_commercial_farm_link('${reactivatedB}');`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select status from public.commercial_account_farm_links where id = '${reactivatedB}';`)), "ended",
  "responsável financeiro pode encerrar vínculo ativo");

  const raceRequest2 = scalar(runAs(sqlClient, ids.payer2,
    `select public.request_commercial_farm_link('${account2}', '${ids.farmRace}');`));
  const raceRequest3 = scalar(runAs(sqlClient, ids.payer3,
    `select public.request_commercial_farm_link('${account3}', '${ids.farmRace}');`));
  const approvals = await Promise.allSettled([
    runAsAsync(sqlClient, ids.ownerRace,
      `select public.approve_commercial_farm_link('${raceRequest2}');`),
    runAsAsync(sqlClient, ids.ownerRace2,
      `select public.approve_commercial_farm_link('${raceRequest3}');`),
  ]);
  assert.equal(approvals.filter((result) => result.status === "fulfilled").length, 1,
    "aprovações concorrentes em contas distintas devem serializar por fazenda");
  assert.equal(approvals.filter((result) => result.status === "rejected").length, 1);
  assert.equal(scalar(sql(
    `select count(*) from public.commercial_account_farm_links where fazenda_id = '${ids.farmRace}' and status = 'active';`)), "1",
  "índice parcial garante no máximo uma conta ativa por fazenda");
  const rejectedRequest = approvals[0].status === "rejected" ? raceRequest2 : raceRequest3;
  const rejectedPayer = approvals[0].status === "rejected" ? ids.payer2 : ids.payer3;
  runAs(sqlClient, rejectedPayer,
    `select public.end_commercial_farm_link('${rejectedRequest}');`);
  assert.equal(scalar(runAs(sqlClient, rejectedPayer,
    `select status from public.commercial_account_farm_links where id = '${rejectedRequest}';`)), "cancelled",
  "responsável financeiro pode cancelar o próprio pedido pendente perdedor da corrida");
  assert.match(approvals.find((result) => result.status === "rejected").reason.message,
    /COMMERCIAL_FARM_ALREADY_LINKED|23505/);

  runAs(sqlClient, ids.payer1,
    `select public.start_commercial_responsible_transfer('${account1}', '${ids.recipient}');`);
  expectError(() => runAs(sqlClient, ids.outsider,
    `select public.accept_commercial_responsible_transfer('${account1}');`),
  /COMMERCIAL_TRANSFER_ACCEPTANCE_REQUIRED/, "terceiro não pode assumir responsabilidade financeira");
  assert.equal(scalar(runAs(sqlClient, ids.recipient,
    `select count(*) from public.commercial_accounts where id = '${account1}';`)), "0",
  "destinatário não vê a conta antes de aceitar");
  runAs(sqlClient, ids.recipient,
    `select public.accept_commercial_responsible_transfer('${account1}');`);
  assert.equal(scalar(runAs(sqlClient, ids.recipient,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "1");
  expectError(() => runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`),
  /COMMERCIAL_ACCOUNT_FORBIDDEN/, "responsável anterior perde acesso após transferência");

  runAs(sqlClient, ids.recipient,
    `select public.start_commercial_responsible_transfer('${account1}', '${ids.payer2}');`);
  runAs(sqlClient, ids.payer2,
    `select public.cancel_commercial_responsible_transfer('${account1}');`);
  assert.equal(scalar(runAs(sqlClient, ids.recipient,
    `select financial_responsible_user_id from public.commercial_accounts where id = '${account1}';`)), ids.recipient,
  "destinatário pode recusar uma transferência pendente");

  runAs(sqlClient, ids.recipient,
    `select public.start_commercial_responsible_transfer('${account1}', '${ids.payer2}');`);
  const transferRace = await Promise.allSettled([
    runAsAsync(sqlClient, ids.payer2,
      `select public.accept_commercial_responsible_transfer('${account1}');`),
    runAsAsync(sqlClient, ids.recipient,
      `select public.cancel_commercial_responsible_transfer('${account1}');`),
  ]);
  assert.equal(transferRace.filter((result) => result.status === "fulfilled").length, 1,
    "aceite e cancelamento concorrentes de transferência devem ter um único resultado");
  assert.equal(transferRace.filter((result) => result.status === "rejected").length, 1);
  const accountState = sql(
    `select financial_responsible_user_id || ':' || coalesce(pending_financial_responsible_user_id::text, 'none') from public.commercial_accounts where id = '${account1}';`);
  assert.ok(accountState === `${ids.recipient}:none` || accountState === `${ids.payer2}:none`,
    "a transferência concorrente deixa exatamente um responsável e nenhum estado pendente");

  return { account1, account2, account3, raceRequests: [raceRequest2, raceRequest3], transferRace: accountState };
}

async function waitUntilReady(docker, container) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    try {
      docker(["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "postgres"]);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error("COMMERCIAL_TEST_DATABASE_NOT_READY");
}

async function main() {
  const { docker, cleanEnv, endpoint, fingerprint } = createDockerClient();
  const recovered = await recoverV3Runs(docker, fingerprint);
  if (recovered.length) console.log("Execuções SQL anteriores:", JSON.stringify(recovered));
  requireLocalImages(docker, [image]);

  const runId = randomUUID();
  const owner = await beginV3Run(runId, "sql", fingerprint);
  const containerLabel = `${label}=${runId}`;
  let container;
  let executionFailure;
  let cleanupFailure;
  let workDependencyHeld = false;

  try {
    owner.uncertain(true);
    container = docker(["create", "--pull=never", "--restart=no", "--network", "none",
      "--label", containerLabel, "--env", "POSTGRES_HOST_AUTH_METHOD=trust", image]).trim();
    assert.match(container, containerIdPattern, "container ID completo esperado");
    owner.uncertain(false);

    owner.uncertain(true);
    docker(["start", container]);
    owner.uncertain(false);

    owner.dependency(1);
    workDependencyHeld = true;
    try {
      await waitUntilReady(docker, container);
      const sqlClient = createSqlClient({ dockerHost: endpoint, container, owner, cleanEnv });
      const migrationDirectory = path.join(root, "supabase", "migrations");
      const migrations = readdirSync(migrationDirectory).filter((name) => name.endsWith(".sql")).sort();
      for (const name of migrations) {
        sqlClient.sql(readFileSync(path.join(migrationDirectory, name), "utf8"));
      }
      assertCommercialTablePrivileges(sqlClient);
      const ids = newFixture();
      sqlClient.sql(fixtureSql(ids));
      const result = await authenticateAndTest(sqlClient, ids);
      console.log(`PostgreSQL isolado: ${migrations.length} migrations aplicadas; autorização, RLS, contagem e concorrência verificadas.`);
      console.log(`Corrida de transferência terminou em: ${result.transferRace}`);
    } finally {
      if (workDependencyHeld) {
        owner.dependency(-1);
        workDependencyHeld = false;
      }
    }
  } catch (error) {
    executionFailure = error;
  } finally {
    if (!owner.record.uncertain && owner.record.dependents === 0) {
      try {
        if (container) {
          const inspect = JSON.parse(docker(["inspect", "--format",
            `{"id":{{json .Id}},"run":{{json (index .Config.Labels "${label}")}},"mounts":{{json .Mounts}},"network":{{json .HostConfig.NetworkMode}},"state":{{json .State.Status}}}`,
            container]));
          assert.equal(inspect.id, container, "container próprio esperado");
          assert.equal(inspect.run, runId, "label de propriedade esperado");
          assert.deepEqual(inspect.mounts, [], "nenhum volume/mount permitido");
          assert.equal(inspect.network, "none", "rede externa proibida");
          if (inspect.state === "running") {
            owner.uncertain(true);
            docker(["stop", "--time", "10", container]);
            owner.uncertain(false);
          }
        }
        cleanupV3Http(docker, runId, null, label);
        owner.finish(true);
      } catch (error) {
        cleanupFailure = error;
        try { await owner.finish(false); } catch (registryError) {
          cleanupFailure = new AggregateError([error, registryError], "COMMERCIAL_TEST_CLEANUP_AND_REGISTRY_FAILED");
        }
      }
    } else {
      try { await owner.finish(false); } catch (error) { cleanupFailure = error; }
    }
  }

  if (executionFailure && cleanupFailure) {
    throw new AggregateError([executionFailure, cleanupFailure], "COMMERCIAL_TEST_EXECUTION_AND_CLEANUP_FAILED");
  }
  if (cleanupFailure) throw cleanupFailure;
  if (executionFailure) throw executionFailure;
}

assert.deepEqual(process.argv.slice(2), ["--run-local"],
  "Uso: node tests/codex/commercial-account-foundation.local.mjs --run-local (cria e remove somente seu PostgreSQL isolado)");
await main();
