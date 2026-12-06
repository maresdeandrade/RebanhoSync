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

function sqlText(value) {
  return value === null ? "null" : `'${String(value).replaceAll("'", "''")}'`;
}

function capacitySnapshot(sqlClient, actor, accountId) {
  return scalar(runAs(sqlClient, actor, `
select concat_ws('|',
  coalesce(contracted_animal_capacity::text, 'NULL'),
  active_animal_count::text,
  coalesce(available_animal_capacity::text, 'NULL'),
  coalesce(excess_animal_count::text, 'NULL'),
  capacity_status,
  capacity_version::text
)
from public.get_commercial_account_capacity_snapshot('${accountId}');`));
}

function setCapacity(sqlClient, actor, accountId, capacity, expectedVersion, operationId, reference = "COM-02 isolated fixture") {
  return scalar(runAs(sqlClient, actor, `
select concat_ws('|',
  coalesce(previous_capacity::text, 'NULL'),
  coalesce(contracted_animal_capacity::text, 'NULL'),
  capacity_version::text,
  changed::text,
  replayed::text
)
from public.admin_set_commercial_account_capacity(
  '${accountId}', ${capacity === null ? "null" : capacity}, ${expectedVersion},
  '${operationId}', ${sqlText(reference)}
);`));
}

function newFixture() {
  const ids = Object.fromEntries([
    "payer1", "payer2", "payer3", "recipient", "outsider", "superAdmin",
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
insert into public.app_superadmins(user_id, notes) values ('${ids.superAdmin}', 'COM-02 isolated fixture');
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

async function exerciseCommercialCapacity(sqlClient, ids, account1) {
  const { sql } = sqlClient;
  const accountWithoutFarms = scalar(runAs(sqlClient, ids.payer2,
    "select public.create_commercial_account('Conta COM-02 sem fazendas');"));
  const accountOwnedByAdmin = scalar(runAs(sqlClient, ids.superAdmin,
    "select public.create_commercial_account('Conta COM-02 do administrador');"));

  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "NULL|3|NULL|NULL|NOT_CONFIGURED|0", "conta sem capacidade não infere zero ou ilimitado");
  assert.equal(capacitySnapshot(sqlClient, ids.payer2, accountWithoutFarms),
    "NULL|0|NULL|NULL|NOT_CONFIGURED|0", "conta nova começa não configurada");
  assert.equal(scalar(runAs(sqlClient, ids.superAdmin, "select public.is_app_admin();")), "t");
  assert.equal(scalar(runAs(sqlClient, ids.payer1, "select public.is_app_admin();")), "f");

  expectError(() => setCapacity(sqlClient, ids.payer1, account1, 500, 0, randomUUID()),
    /COMMERCIAL_ADMIN_REQUIRED/, "responsável financeiro não configura capacidade");
  expectError(() => setCapacity(sqlClient, ids.ownerA, account1, 500, 0, randomUUID()),
    /COMMERCIAL_ADMIN_REQUIRED/, "papel operacional não configura capacidade");
  expectError(() => setCapacity(sqlClient, ids.superAdmin, accountOwnedByAdmin, 100, 0, randomUUID()),
    /COMMERCIAL_CAPACITY_SELF_ADMIN_FORBIDDEN/, "superadmin não altera a própria conta financeira");
  expectError(() => setCapacity(sqlClient, ids.superAdmin, account1, -1, 0, randomUUID()),
    /COMMERCIAL_CAPACITY_INVALID/, "capacidade negativa é rejeitada");
  expectError(() => setCapacity(sqlClient, ids.superAdmin, account1, null, 0, randomUUID()),
    /COMMERCIAL_CAPACITY_INVALID/, "NULL não pode remover capacidade configurada");
  expectError(() => runAs(sqlClient, ids.superAdmin,
    `select * from public.admin_set_commercial_account_capacity('${account1}', 2147483648::integer, 0, '${randomUUID()}', null);`),
  /out of range|22003/i, "valor fora do limite do tipo integer é rejeitado pelo PostgreSQL");

  const initialOperation = randomUUID();
  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 500, 0, initialOperation),
    "NULL|500|1|true|false", "primeira alteração registra capacidade e avança a versão");
  assert.equal(scalar(runAs(sqlClient, ids.superAdmin, `select count(*)
    from public.app_admin_audit_events
    where id = '${initialOperation}'
      and actor_user_id = '${ids.superAdmin}'
      and target_type = 'commercial_account' and target_id = '${account1}'
      and state_before -> 'contracted_animal_capacity' = 'null'::jsonb
      and state_before ->> 'capacity_version' = '0'
      and state_after ->> 'contracted_animal_capacity' = '500'
      and state_after ->> 'capacity_version' = '1'
      and metadata ->> 'operation_id' = '${initialOperation}'
      and metadata ->> 'expected_version' = '0'
      and metadata ->> 'reference' = 'COM-02 isolated fixture'
      and created_at is not null;`)), "1",
  "auditoria registra ator confiável, instante, referência, estado e identidade da operação");
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "500|3|497|0|WITHIN_LIMIT|1", "consulta deriva capacidade disponível");
  expectError(() => setCapacity(sqlClient, ids.superAdmin, account1, null, 1, randomUUID()),
    /COMMERCIAL_CAPACITY_INVALID/, "capacidade configurada não pode ser limpa por caminho ordinário");
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "500|3|497|0|WITHIN_LIMIT|1", "tentativa de limpeza não altera capacidade nem versão");
  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 500, 0, initialOperation),
    "NULL|500|1|true|true", "retry confirmado devolve o recibo original sem reaplicar");

  const noOpOperation = randomUUID();
  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 500, 1, noOpOperation),
    "500|500|1|false|false", "novo pedido com o mesmo valor não altera capacidade nem versão");
  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 500, 1, noOpOperation),
    "500|500|1|false|true", "retry de no-op não duplica nem simula mudança");
  assert.equal(scalar(sql(`select count(*) from public.app_admin_audit_events
    where target_id = '${account1}' and action = 'COMMERCIAL_ACCOUNT_CAPACITY_SET';`)), "1",
  "no-op não é registrado como alteração de capacidade");
  assert.equal(scalar(sql(`select count(*) from public.app_admin_audit_events
    where id = '${noOpOperation}' and action = 'COMMERCIAL_ACCOUNT_CAPACITY_NOOP'
      and state_before = state_after;`)), "1",
  "recibo de no-op é distinto e não inventa uma mudança de estado");

  assert.equal(setCapacity(sqlClient, ids.superAdmin, accountWithoutFarms, 0, 0, randomUUID()),
    "NULL|0|1|true|false", "capacidade zero é permitida e distinta de NULL");
  assert.equal(capacitySnapshot(sqlClient, ids.payer2, accountWithoutFarms),
    "0|0|0|0|AT_LIMIT|1", "zero de capacidade e consumo deriva AT_LIMIT");
  sql(`create function public.com02_capacity_snapshot_delay() returns trigger
language plpgsql as $$ begin
  if new.id = '${accountWithoutFarms}'::uuid and new.contracted_animal_capacity = 2 then
    perform pg_sleep(1.5);
  end if;
  return new;
end $$;
create trigger com02_capacity_snapshot_delay before update of contracted_animal_capacity
on public.commercial_accounts for each row execute function public.com02_capacity_snapshot_delay();`);
  const snapshotRaceOperation = randomUUID();
  const capacityWrite = runAsAsync(sqlClient, ids.superAdmin,
    `select * from public.admin_set_commercial_account_capacity(
      '${accountWithoutFarms}', 2, 1, '${snapshotRaceOperation}', 'COM-02 snapshot race');`);
  const activeWriteDeadline = Date.now() + 5000;
  let capacityWriteActive = false;
  while (Date.now() < activeWriteDeadline) {
    capacityWriteActive = scalar(sql(`select count(*) from pg_stat_activity
      where pid <> pg_backend_pid() and state = 'active'
        and query like '%public.admin_set_commercial_account_capacity%'
        and query like '%${accountWithoutFarms}%';`)) === "1";
    if (capacityWriteActive) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(capacityWriteActive, "setter concorrente está dentro da transação antes da leitura");
  assert.equal(capacitySnapshot(sqlClient, ids.payer2, accountWithoutFarms),
    "0|0|0|0|AT_LIMIT|1", "snapshot concorrente observa capacidade e versão anteriores coerentes");
  await capacityWrite;
  assert.equal(capacitySnapshot(sqlClient, ids.payer2, accountWithoutFarms),
    "2|0|2|0|WITHIN_LIMIT|2", "snapshot após commit observa capacidade e versão novas coerentes");
  sql("drop trigger com02_capacity_snapshot_delay on public.commercial_accounts; drop function public.com02_capacity_snapshot_delay();");
  const zeroOperation = randomUUID();
  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 0, 1, zeroOperation),
    "500|0|2|true|false", "redução para zero é uma alteração auditável");
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "0|3|0|3|OVER_LIMIT|2", "excedente é indicador, não bloqueio");

  runAs(sqlClient, ids.ownerA,
    `insert into public.animais(fazenda_id, identificacao, sexo) values ('${ids.farmA}', 'COM02-OVER-LIMIT', 'F');`);
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "0|4|0|4|OVER_LIMIT|2", "registro factual continua aceito acima da capacidade");

  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 4, 2, randomUUID()),
    "0|4|3|true|false", "aumento da capacidade atualiza versão e histórico");
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "4|4|0|0|AT_LIMIT|3", "consumo igual ao limite deriva AT_LIMIT");
  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 3, 3, randomUUID()),
    "4|3|4|true|false", "redução abaixo do consumo não altera fatos pecuários");
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "3|4|0|1|OVER_LIMIT|4", "redução deriva excedente sem reescrever animais");
  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 5, 4, randomUUID()),
    "3|5|5|true|false", "capacidade superior ao consumo deriva saldo disponível");
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "5|4|1|0|WITHIN_LIMIT|5", "consumo inferior ao limite deriva WITHIN_LIMIT");

  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 500, 0, initialOperation),
    "NULL|500|1|true|true", "replay antigo devolve recibo original após alteração posterior");
  assert.equal(scalar(sql(`select contracted_animal_capacity::text || '|' || capacity_version::text
    from public.commercial_accounts where id = '${account1}';`)), "5|5",
  "replay não restaura capacidade antiga");
  expectError(() => setCapacity(sqlClient, ids.superAdmin, account1, 6, 4, randomUUID()),
    /COMMERCIAL_CAPACITY_VERSION_CONFLICT/, "versão esperada obsoleta é recusada");
  expectError(() => setCapacity(sqlClient, ids.superAdmin, account1, 501, 0, initialOperation),
    /COMMERCIAL_CAPACITY_OPERATION_ID_REUSED/, "reutilização divergente da identidade de operação é recusada");

  const concurrentIds = [randomUUID(), randomUUID()];
  const concurrent = await Promise.allSettled([
    runAsAsync(sqlClient, ids.superAdmin, `select * from public.admin_set_commercial_account_capacity(
      '${account1}', 6, 5, '${concurrentIds[0]}', 'COM-02 concurrent A');`),
    runAsAsync(sqlClient, ids.superAdmin, `select * from public.admin_set_commercial_account_capacity(
      '${account1}', 7, 5, '${concurrentIds[1]}', 'COM-02 concurrent B');`),
  ]);
  assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1,
    "duas alterações sobre a mesma versão têm somente um vencedor");
  assert.equal(concurrent.filter((result) => result.status === "rejected").length, 1);
  assert.match(concurrent.find((result) => result.status === "rejected").reason.message,
    /COMMERCIAL_CAPACITY_VERSION_CONFLICT/);
  assert.match(scalar(sql(`select contracted_animal_capacity::text || '|' || capacity_version::text
    from public.commercial_accounts where id = '${account1}';`)), /^(6|7)\|6$/,
  "lock por conta e versão esperada impedem lost update");

  const recoveryOperation = randomUUID();
  const beforeRecovery = scalar(sql(`select contracted_animal_capacity::text || '|' || capacity_version::text
    from public.commercial_accounts where id = '${account1}';`));
  const previousCapacity = beforeRecovery.split("|")[0];
  sql(`create function public.com02_capacity_audit_failure() returns trigger
language plpgsql as $$ begin
  if new.action = 'COMMERCIAL_ACCOUNT_CAPACITY_SET' and new.target_id = '${account1}' then
    raise exception 'synthetic capacity audit failure';
  end if;
  return new;
end $$;
create trigger com02_capacity_audit_failure before insert on public.app_admin_audit_events
for each row execute function public.com02_capacity_audit_failure();`);
  expectError(() => setCapacity(sqlClient, ids.superAdmin, account1, 8, 6, recoveryOperation, "COM-02 atomic retry"),
    /synthetic capacity audit failure/, "falha do histórico deve abortar a alteração");
  assert.equal(scalar(sql(`select contracted_animal_capacity::text || '|' || capacity_version::text
    from public.commercial_accounts where id = '${account1}';`)), beforeRecovery,
  "falha do insert de auditoria reverte capacidade e versão");
  sql("drop trigger com02_capacity_audit_failure on public.app_admin_audit_events; drop function public.com02_capacity_audit_failure();");
  assert.equal(setCapacity(sqlClient, ids.superAdmin, account1, 8, 6, recoveryOperation, "COM-02 atomic retry"),
    `${previousCapacity}|8|7|true|false`, "retry após rollback conclui uma única alteração auditável");

  expectError(() => runAs(sqlClient, ids.superAdmin,
    `update public.commercial_accounts set contracted_animal_capacity = 999 where id = '${account1}';`),
  /permission denied|42501/i, "nem superadmin escreve diretamente na tabela comercial");
  expectError(() => runAs(sqlClient, ids.payer1,
    `insert into public.app_admin_audit_events(id, actor_user_id, action, target_type, target_id, metadata)
     values ('${randomUUID()}', '${ids.payer1}', 'spoof', 'commercial_account', '${account1}', '{}');`),
  /permission denied|42501/i, "responsável não insere auditoria arbitrária");
  expectError(() => runAs(sqlClient, ids.superAdmin,
    `update public.app_admin_audit_events set action = 'tampered' where id = '${initialOperation}';`),
  /permission denied|42501|append-only/i, "superadmin não reescreve histórico");
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select count(*) from public.app_admin_audit_events where target_id = '${account1}';`)), "0",
  "responsável financeiro não lê o log administrativo global");
  assert.ok(Number(scalar(runAs(sqlClient, ids.superAdmin,
    `select count(*) from public.app_admin_audit_events where target_id = '${account1}' and action = 'COMMERCIAL_ACCOUNT_CAPACITY_SET';`))) >= 7,
  "superadmin autorizado consulta o histórico de capacidade");
  expectError(() => runAs(sqlClient, ids.outsider,
    `select * from public.get_commercial_account_capacity_snapshot('${account1}');`),
  /COMMERCIAL_ACCOUNT_FORBIDDEN/, "terceiro não consulta agregados da conta");
  expectError(() => runAs(sqlClient, ids.ownerA,
    `select * from public.get_commercial_account_capacity_snapshot('${account1}');`),
  /COMMERCIAL_ACCOUNT_FORBIDDEN/, "owner operacional não consulta agregados financeiros");

  return { accountWithoutFarms, accountOwnedByAdmin };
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
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "NULL|0|NULL|NULL|NOT_CONFIGURED|0", "conta recém-criada começa sem capacidade configurada");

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
  await exerciseCommercialCapacity(sqlClient, ids, account1);
  assert.equal(scalar(runAs(sqlClient, ids.ownerA,
    `select count(*) from public.commercial_account_farm_links where commercial_account_id = '${account1}' and status = 'active';`)), "1",
  "proprietário só lê a relação, não dados da outra fazenda");
  expectError(() => runAs(sqlClient, ids.ownerA,
    `select public.get_commercial_account_active_animal_count('${account1}');`),
  /COMMERCIAL_ACCOUNT_FORBIDDEN/, "proprietário operacional não recebe agregação financeira");

  sql(`update public.fazendas set deleted_at = clock_timestamp() where id = '${ids.farmB}';`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "2",
  "fazenda excluída não contribui para quantidade faturável");
  sql(`update public.fazendas set deleted_at = null where id = '${ids.farmB}';`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "4");
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "8|4|4|0|WITHIN_LIMIT|7", "vínculo ativo altera uso derivado sem alterar a capacidade");

  runAs(sqlClient, ids.ownerB, `select public.end_commercial_farm_link('${pendingB}');`);
  assert.equal(scalar(runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "2",
  "proprietário pode encerrar o vínculo e retirar consentimento");
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "8|2|6|0|WITHIN_LIMIT|7", "encerramento do vínculo reduz uso, não a capacidade da conta");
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
  assert.equal(capacitySnapshot(sqlClient, ids.payer1, account1),
    "8|2|6|0|WITHIN_LIMIT|7", "reativação e encerramento preservam capacidade contratada");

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
    `select public.get_commercial_account_active_animal_count('${account1}');`)), "2");
  assert.equal(capacitySnapshot(sqlClient, ids.recipient, account1),
    "8|2|6|0|WITHIN_LIMIT|7", "transferência financeira preserva capacidade e uso da conta");
  expectError(() => runAs(sqlClient, ids.payer1,
    `select public.get_commercial_account_active_animal_count('${account1}');`),
  /COMMERCIAL_ACCOUNT_FORBIDDEN/, "responsável anterior perde acesso após transferência");
  expectError(() => runAs(sqlClient, ids.payer1,
    `select * from public.get_commercial_account_capacity_snapshot('${account1}');`),
  /COMMERCIAL_ACCOUNT_FORBIDDEN/, "responsável anterior também perde acesso ao snapshot comercial");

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
