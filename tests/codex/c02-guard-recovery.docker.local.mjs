import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { cleanupV3Http } from './helpers/v3-http-cleanup.mjs';

test('C02 keeps a surviving child alive, then recovers after its verified normal exit', { skip: process.env.REBANHOSYNC_DOCKER_LIFECYCLE_TEST !== '1', timeout: 120000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'c02-guard-proof-'));
  process.env.REBANHOSYNC_V3_REGISTRY_DIR = root;
  const { beginV3Run, localContext, recoverV3Runs } = await import('./helpers/v3-run-registry.mjs');
  const raw = args => execFileSync('docker', args, { encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout:30000 }).trim();
  const local = localContext(raw), docker = args => raw(['--host', local.endpoint, ...args]);
  const otherId = randomUUID(), other = await beginV3Run(otherId, 'sql', local.fingerprint);
  const artifact = path.join(root, 'owned'); mkdirSync(artifact);
  const list = (key, id) => docker(['ps','-aq','--filter',`label=${key}=${id}`]);
  const persistent = docker(['inspect','--format','{{.Id}}','supabase_db_GestaoAgro']);
  let parent, runId, proofFile, cleaned = false, output = '';
  try {
    other.uncertain(true);
    docker(['run','--detach','--rm','--pull=never','--restart=no','--network','none',
      '--label',`rebanhosync.v3.sql.run=${otherId}`,'--env','POSTGRES_HOST_AUTH_METHOD=trust',
      'public.ecr.aws/supabase/postgres:17.6.1.167']);
    other.uncertain(false);
    parent = spawn(process.execPath, ['tests/codex/c02-managed-owner.fixture.mjs', artifact, 'cooperative'],
      { env:{ ...process.env, REBANHOSYNC_V3_REGISTRY_DIR:root }, stdio:['ignore','pipe','pipe'], windowsHide:true });
    await Promise.race([
      (async () => { for await (const chunk of parent.stdout) { output += chunk; if (/READY\s+\d+/.test(output)) return; } throw Error('OWNER_ENDED_BEFORE_READY'); })(),
      once(parent, 'exit').then(() => { throw Error('OWNER_ENDED_EARLY'); }),
    ]);
    runId = JSON.parse(readFileSync(path.join(artifact, 'run.json'), 'utf8')).runId;
    const record = JSON.parse(readFileSync(path.join(root, `${runId}.json`), 'utf8'));
    proofFile = path.join(root, `${runId}.${record.proofToken}.done`);
    parent.kill('SIGKILL'); await once(parent, 'exit');
    const live = await recoverV3Runs(docker, local.fingerprint);
    assert.equal(live.find(x => x.name === `${runId}.json`).status, 'dependent_indeterminate_preserved');
    assert.ok(list('com.rebanhosync.c02.run', runId));
    assert.ok(list('rebanhosync.v3.sql.run', otherId));
    writeFileSync(path.join(artifact, 'stop'), 'stop');
    for (let i = 0; i < 240 && !existsSync(proofFile); i++) await new Promise(resolve => setTimeout(resolve, 250));
    if (!existsSync(proofFile)) {
      let state = 'status_unavailable'; try { state = JSON.parse(readFileSync(`${proofFile}.status`, 'utf8')).state; } catch {}
      throw Error(`C02_COMPLETION_PROOF_ABSENT:${state}:${root}`);
    }
    const recovered = await recoverV3Runs(docker, local.fingerprint);
    assert.equal(recovered.find(x => x.name === `${runId}.json`).status, 'recovered');
    assert.equal(list('com.rebanhosync.c02.run', runId), '');
    assert.ok(list('rebanhosync.v3.sql.run', otherId));
    assert.equal(docker(['inspect','--format','{{.Id}}','supabase_db_GestaoAgro']), persistent);
    cleaned = true;
  } finally {
    writeFileSync(path.join(artifact, 'stop'), 'stop');
    if (parent && parent.exitCode === null && parent.signalCode === null) { parent.kill('SIGKILL'); await once(parent, 'exit'); }
    cleanupV3Http(docker, otherId, null, 'rebanhosync.v3.sql.run');
    await other.finish(true);
    if (cleaned) rmSync(root, { recursive:true, force:true });
    else console.error(`PRESERVED_SYNTHETIC_C02_DIAGNOSTICS:${root}`);
  }
});
