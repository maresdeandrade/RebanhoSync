// Opt-in owner of NEW disposable C02 containers. Never adopts an existing name.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { beginV3Run, localContext, recoverV3Runs } from "../../tests/codex/helpers/v3-run-registry.mjs";
import { requireLocalImages } from "../../tests/codex/helpers/v3-http-cleanup.mjs";

const exec = promisify(execFile);
const image = "public.ecr.aws/supabase/postgres:17.6.1.167";
const ownerLabel = "com.rebanhosync.c02.run";
const idPattern = /^[a-f0-9]{64}$/;
const inspectFormat = `{"id":{{json .Id}},"runId":{{json (index .Config.Labels "${ownerLabel}")}},"state":{{json .State.Status}},"mounts":{{json .Mounts}}}`;
const realDocker = async args => {
  const result = await exec("docker", args, {
    encoding: "utf8", timeout: 15000, maxBuffer: 4 * 1024 * 1024,
  });
  return args[0] === "logs" ? result.stdout + result.stderr : result.stdout;
};

export async function withDisposableC02({ scope, run, docker = realDocker,
  artifactDir = mkdtempSync(path.join(tmpdir(), "rebanhosync-c02-run-")),
  signal, readinessMs = 90000, runId = randomUUID(), enableCron = false, cronDatabase = null }) {
  assert(["p11", "f6"].includes(scope), "C02_SCOPE_REQUIRED");
  assert.equal(typeof run, "function", "C02_HARNESS_REQUIRED");
  assert(cronDatabase === null || /^[a-z][a-z0-9_]*$/.test(cronDatabase), "C02_CRON_DATABASE_INVALID");
  signal?.throwIfAborted();
  assert.match(runId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "C02_INVALID_RUN_ID");
  const name = `rebanhosync-c02-${scope}-sql-${BigInt(`0x${runId.replaceAll("-", "")}`)}`;
  const cidfile = path.join(artifactDir, "cid");
  assert(!existsSync(cidfile), "C02_CIDFILE_ALREADY_EXISTS");
  const record = { runId, name, image, scope, container: null, status: "creating", warnings: [] };
  const save = () => writeFileSync(path.join(artifactDir, "run.json"), JSON.stringify(record, null, 2) + "\n");
  let id, failure, value;
  save();
  try {
    id = (await docker(["create", "--rm", "--pull=never", "--restart=no",
      "--name", name, "--label", `${ownerLabel}=${runId}`, "--cidfile", cidfile,
      "--publish", "127.0.0.1::5432", "--env", `POSTGRES_DB=rebanhosync_c02_${scope}`,
      "--env", "POSTGRES_HOST_AUTH_METHOD=trust", "--env", "PGDATA=/var/lib/postgresql/c02-data",
      image, "postgres", "-D", "/var/lib/postgresql/c02-data", "-c", "listen_addresses=*",
      ...(enableCron ? ["-c", "shared_preload_libraries=pg_cron", "-c", `cron.database_name=${cronDatabase ?? `rebanhosync_c02_${scope}`}`, "-c", "cron.launch_active_jobs=off"] : [])])).trim();
    assert(idPattern.test(id), "C02_INVALID_CONTAINER_ID");
    record.container = id;
    record.status = "created";
    save();
    signal?.throwIfAborted();
    await docker(["start", id]);
    const deadline = Date.now() + readinessMs;
    let ready = false;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      try {
        await docker(["exec", id, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", `rebanhosync_c02_${scope}`]);
        ready = true;
        break;
      } catch {
        await delay(Math.min(250, Math.max(0, deadline - Date.now())), undefined, { signal });
      }
    }
    assert(ready, "C02_DATABASE_NOT_READY");
    const binding = (await docker(["port", id, "5432/tcp"])).trim();
    assert.match(binding, /^127\.0\.0\.1:\d+$/, "C02_LOOPBACK_BINDING_REQUIRED");
    const port = Number(binding.split(":")[1]);
    assert(port > 0 && port <= 65535, "C02_INVALID_PORT");
    record.status = "running";
    save();
    signal?.throwIfAborted();
    value = await run({ container: id, name, port, scope, artifactDir, runId });
  } catch (error) {
    failure = error;
  } finally {
    // A lost create response can still leave our CID file. Never fall back to a name/prefix.
    if (!idPattern.test(id ?? "") && existsSync(cidfile)) id = readFileSync(cidfile, "utf8").trim();
    if (idPattern.test(id ?? "")) {
      record.container = id;
      try {
        let owned;
        try { owned = JSON.parse(await docker(["inspect", "--format", inspectFormat, id])); }
        catch (error) {
          if (!/No such (object|container)/i.test(`${error.message} ${error.stderr ?? ""}`)) throw error;
        }
        if (owned) {
          assert(owned.id === id && owned.runId === runId && owned.mounts.length === 0, "C02_CONTAINER_OWNERSHIP_MISMATCH");
          try {
            const logs = await docker(["logs", "--tail", "200", id]);
            const safe = logs.split("\n").map(line => /password|secret|token|authorization|jwt|postgres(?:ql)?:\/\/|eyJ[\w-]+\.[\w-]+\.[\w-]+/i.test(line) ? "[REDACTED]" : line).join("\n");
            writeFileSync(path.join(artifactDir, "container.log"), safe);
          } catch { record.warnings.push("container_logs_unavailable"); }
          if (owned.state === "running") await docker(["stop", "--time", "10", id]);
          else await docker(["rm", id]);
        }
        record.status = "cleaned";
      } catch (cleanupError) {
        record.status = "cleanup_failed";
        failure = failure ? new AggregateError([failure, cleanupError], "C02_EXECUTION_AND_CLEANUP_FAILED") : cleanupError;
      }
    } else {
      record.status = "creation_indeterminate";
      record.warnings.push("container_creation_indeterminate_manual_recovery_required");
    }
    save();
  }
  if (failure) throw failure;
  return value;
}

export async function withManagedC02({ scope, run, artifactDir = mkdtempSync(path.join(tmpdir(), "rebanhosync-c02-run-")), signal, enableCron = false, cronDatabase = null }) {
  console.log(`C02 lifecycle diagnostics: ${artifactDir}`);
  const cleanEnv = { ...process.env }; delete cleanEnv.DOCKER_HOST; delete cleanEnv.DOCKER_CONTEXT;
  const raw = args => execFileSync("docker", args, { encoding:"utf8", stdio:["ignore","pipe","pipe"], timeout:30000, env:cleanEnv }).trim();
  const local = localContext(raw);
  const syncDocker = args => raw(["--host", local.endpoint, ...args]);
  const recovered = await recoverV3Runs(syncDocker, local.fingerprint);
  if (recovered.length) console.log("C02 recovery:", JSON.stringify(recovered));
  requireLocalImages(syncDocker, [image]);
  const runId = randomUUID();
  const owner = await beginV3Run(runId, "c02", local.fingerprint);
  const docker = async args => {
    if (["stop", "rm"].includes(args[0]) && owner.record.dependents > 0) throw Error("C02_DEPENDENT_INDETERMINATE_PRESERVED");
    const mutating = args[0] === "create" || args[0] === "start";
    const dependent = mutating || args[0] === "exec";
    if (mutating) owner.uncertain(true);
    if (dependent) owner.dependency(1);
    let result;
    try { result = await exec("docker", ["--host", local.endpoint, ...args], { encoding:"utf8", timeout:15000, maxBuffer:4*1024*1024, env:cleanEnv }); }
    catch (error) {
      if (dependent && Number.isInteger(error.code) && !error.killed && !error.signal) owner.dependency(-1);
      throw error;
    }
    if (dependent) owner.dependency(-1);
    if (mutating) owner.uncertain(false);
    return args[0] === "logs" ? result.stdout + result.stderr : result.stdout;
  };
  let failure, value;
  try {
    value = await withDisposableC02({ scope, signal, artifactDir, docker, runId, enableCron, cronDatabase, run: async context => {
      owner.dependency(1);
      let finished = false;
      try {
        const result = await run({ ...context, dockerHost: local.endpoint, completionProof: () => owner.completionProof() });
        finished = true; return result;
      } catch (error) {
        finished = (Number.isInteger(error.code) || Number.isInteger(error.status)) && !error.signal && !error.killed;
        throw error;
      } finally { if (finished) owner.dependency(-1); }
    } });
  } catch (error) { failure = error; }
  finally {
    let cleaned = false;
    try { cleaned = JSON.parse(readFileSync(path.join(artifactDir, "run.json"), "utf8")).status === "cleaned"; } catch { /* Preserve indeterminate ownership. */ }
    try { await owner.finish(cleaned && !owner.record.uncertain); }
    catch (error) { failure = failure ? new AggregateError([failure, error], "C02_EXECUTION_AND_REGISTRY_FAILED") : error; }
  }
  if (failure) throw failure;
  return value;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [consent, scope, mode, ...extra] = process.argv.slice(2);
  assert(consent === "--run-local" && ["p11", "f6"].includes(scope) && !extra.length &&
    (!mode || (scope === "f6" && mode === "integration")),
  "Usage (creates/deletes only its NEW container): --run-local p11|f6 [integration]");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("C02_EXECUTION_INTERRUPTED"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const timeout = setTimeout(() => controller.abort(new Error("C02_EXECUTION_TIMEOUT")), 20 * 60 * 1000);
  const artifactDir = mkdtempSync(path.join(tmpdir(), "rebanhosync-c02-run-"));
  let failure;
  try {
    await withManagedC02({ scope, signal: controller.signal, artifactDir, run: async context => {
      const childEnv = { ...process.env, DOCKER_HOST: context.dockerHost }; delete childEnv.DOCKER_CONTEXT;
      const proof = context.completionProof();
      const { stdout } = await exec(process.execPath, ["scripts/codex/c02-child-guard.mjs", proof.path, context.runId, proof.token,
        "tests/codex/sanitario-c02-p11.local.mjs", context.name, String(context.port), scope, ...(mode ? [mode] : [])],
      { cwd: root, signal: controller.signal, maxBuffer: 4 * 1024 * 1024, env: childEnv, detached: true, windowsHide: true });
      process.stdout.write(stdout);
    } });
  } catch (error) { failure = error; }
  finally {
    clearTimeout(timeout);
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
  if (failure) throw failure;
}
