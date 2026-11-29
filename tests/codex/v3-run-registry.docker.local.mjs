import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { cleanupV3Http } from './helpers/v3-http-cleanup.mjs';

test('crash recovery preserves live dependents and reconciles safely identified late resources', { skip: process.env.REBANHOSYNC_DOCKER_LIFECYCLE_TEST !== '1', timeout: 180000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'v3-crash-test-'));
  process.env.REBANHOSYNC_V3_REGISTRY_DIR = root;
  const { localContext, recoverV3Runs } = await import('./helpers/v3-run-registry.mjs');
  const raw = args => execFileSync('docker', args, { encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim();
  const local = localContext(raw);
  const docker = args => raw(['--host', local.endpoint, ...args]);
  const ids = Array.from({ length:5 }, () => randomUUID());
  const children = [];
  let external, dependentPid, managedDependentPid, managedRun, orphanDir, managedOutput = '';
  let cooperativeDir, cooperativeRun, cooperativeGuard, cooperativeOutput = '';
  async function launch(id, mode) {
    const child = spawn(process.execPath, ['tests/codex/v3-registry-child.fixture.mjs', id, local.fingerprint, local.endpoint, mode], { env: { ...process.env, REBANHOSYNC_V3_REGISTRY_DIR: root }, stdio:['ignore','pipe','pipe'] });
    children.push(child);
    const [data] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error('fixture exited early'); })]);
    assert.match(data.toString(), /READY/);
    if (mode === 'c02-dependent') dependentPid = Number(data.toString().match(/READY\s+(\d+)/)?.[1]);
    return child;
  }
  const list = (id, label = 'rebanhosync.v3.sql.run') => docker(['ps','-aq','--filter',`label=${label}=${id}`]);
  try {
    external = docker(['create','--pull=never','--network','none','public.ecr.aws/supabase/postgres:17.6.1.167']);
    const crashed = await launch(ids[0], 'partial');
    const live = await launch(ids[1], 'active');
    const c02 = await launch(ids[2], 'c02');
    const late = await launch(ids[3], 'late');
    const parent = await launch(ids[4], 'c02-dependent');
    assert.ok(dependentPid);
    assert.doesNotThrow(() => process.kill(dependentPid, 0));
    assert.ok(list(ids[4], 'com.rebanhosync.c02.run'));
    parent.kill('SIGKILL'); await once(parent, 'exit');
    assert.ok(list(ids[2], 'com.rebanhosync.c02.run'));
    c02.kill('SIGKILL'); await once(c02, 'exit');
    assert.ok(list(ids[1]));
    crashed.kill('SIGKILL'); await once(crashed, 'exit');
    late.kill('SIGKILL'); await once(late, 'exit');
    const first = await recoverV3Runs(docker, local.fingerprint);
    assert.ok(first.some(x => x.status === 'reconciled_pending_late_creation'));
    assert.ok(first.some(x => x.status === 'active_or_busy_preserved'));
    assert.ok(first.some(x => x.name === `${ids[4]}.json` && x.status === 'dependent_indeterminate_preserved'));
    assert.doesNotThrow(() => process.kill(dependentPid, 0));
    assert.ok(list(ids[4], 'com.rebanhosync.c02.run'));
    assert.ok(first.some(x => x.name === `${ids[0]}.json` && x.status === 'dependent_indeterminate_preserved'));
    assert.equal(list(ids[2], 'com.rebanhosync.c02.run'), '');
    assert.ok(list(ids[1]));
    await new Promise(resolve => setTimeout(resolve, 1500));
    await recoverV3Runs(docker, local.fingerprint);
    assert.equal(list(ids[3]), '');
    docker(['create','--pull=never','--restart=no','--network','none','--label',`rebanhosync.v3.sql.run=${ids[3]}`,'public.ecr.aws/supabase/postgres:17.6.1.167']);
    await recoverV3Runs(docker, local.fingerprint);
    assert.equal(list(ids[3]), ''); assert.ok(list(ids[1]));
    assert.equal(docker(['inspect','--format','{{.Id}}',external]), external);
    await recoverV3Runs(docker, local.fingerprint);
    assert.equal(list(ids[3]), ''); assert.ok(list(ids[1]));
    live.kill('SIGKILL'); await once(live, 'exit');
    await recoverV3Runs(docker, local.fingerprint);
    assert.equal(list(ids[1]), '');
    const { withManagedC02 } = await import('../../scripts/codex/run-sanitario-c02-disposable.mjs');
    const artifactDir = path.join(root, 'managed-c02'); mkdirSync(artifactDir);
    const value = await withManagedC02({ scope:'p11', artifactDir, run: async ({ container, dockerHost }) => {
      assert.equal(dockerHost, local.endpoint);
      assert.equal(docker(['inspect','--format','{{.Id}}',container]), container);
      return 'managed-ok';
    } });
    assert.equal(value, 'managed-ok');
    assert.equal(docker(['inspect','--format','{{.Id}}',external]), external);
    const failureDir = path.join(root, 'managed-c02-failure'); mkdirSync(failureDir);
    await assert.rejects(withManagedC02({ scope:'p11', artifactDir:failureDir, run: async () => {
      throw Object.assign(Error('synthetic harness failure'), { code: 1 });
    } }), /synthetic harness failure/);
    const failureRecord = JSON.parse(readFileSync(path.join(failureDir, 'run.json'), 'utf8'));
    assert.equal(failureRecord.status, 'cleaned');
    assert.equal(list(failureRecord.runId, 'com.rebanhosync.c02.run'), '');
    assert.equal(docker(['inspect','--format','{{.Id}}',external]), external);
    orphanDir = path.join(root, 'orphan-c02'); mkdirSync(orphanDir);
    const managedParent = spawn(process.execPath, ['tests/codex/c02-managed-owner.fixture.mjs', orphanDir], { env: { ...process.env, REBANHOSYNC_V3_REGISTRY_DIR: root }, stdio:['ignore','pipe','pipe'] });
    children.push(managedParent);
    await Promise.race([
      (async () => { for await (const chunk of managedParent.stdout) { managedOutput += chunk; if (/READY\s+\d+/.test(managedOutput)) return; } throw Error('managed fixture ended before ready'); })(),
      once(managedParent, 'exit').then(() => { throw Error('managed fixture exited early'); }),
    ]);
    managedDependentPid = Number(managedOutput.match(/READY\s+(\d+)/)[1]);
    managedRun = JSON.parse(readFileSync(path.join(orphanDir, 'run.json'), 'utf8')).runId;
    const readyFile = path.join(orphanDir, 'child-ready');
    const before = statSync(readyFile).mtimeMs;
    managedParent.kill('SIGKILL'); await once(managedParent, 'exit');
    const managedRecovery = await recoverV3Runs(docker, local.fingerprint);
    assert.ok(managedRecovery.some(x => x.name === `${managedRun}.json` && x.status === 'dependent_indeterminate_preserved'));
    assert.doesNotThrow(() => process.kill(managedDependentPid, 0));
    assert.ok(list(managedRun, 'com.rebanhosync.c02.run'));
    for (let i = 0; i < 30 && statSync(readyFile).mtimeMs <= before; i++) await new Promise(resolve => setTimeout(resolve, 200));
    assert.ok(statSync(readyFile).mtimeMs > before, 'surviving child must still query the container');
    process.kill(managedDependentPid); managedDependentPid = undefined;
    await new Promise(resolve => setTimeout(resolve, 500));
    const afterDependent = await recoverV3Runs(docker, local.fingerprint);
    assert.ok(afterDependent.some(x => x.name === `${managedRun}.json` && x.status === 'dependent_indeterminate_preserved'));
    assert.ok(list(managedRun, 'com.rebanhosync.c02.run'));
    cooperativeDir = path.join(root, 'cooperative-c02'); mkdirSync(cooperativeDir);
    const cooperativeParent = spawn(process.execPath, ['tests/codex/c02-managed-owner.fixture.mjs', cooperativeDir, 'cooperative'], { env: { ...process.env, REBANHOSYNC_V3_REGISTRY_DIR: root }, stdio:['ignore','pipe','pipe'] });
    children.push(cooperativeParent);
    await Promise.race([
      (async () => { for await (const chunk of cooperativeParent.stdout) { cooperativeOutput += chunk; if (/READY\s+\d+/.test(cooperativeOutput)) return; } throw Error('cooperative fixture ended before ready'); })(),
      once(cooperativeParent, 'exit').then(() => { throw Error('cooperative fixture exited early'); }),
    ]);
    cooperativeGuard = Number(cooperativeOutput.match(/READY\s+(\d+)/)[1]);
    cooperativeRun = JSON.parse(readFileSync(path.join(cooperativeDir, 'run.json'), 'utf8')).runId;
    cooperativeParent.kill('SIGKILL'); await once(cooperativeParent, 'exit');
    const whileActive = await recoverV3Runs(docker, local.fingerprint);
    assert.ok(whileActive.some(x => x.name === `${cooperativeRun}.json` && x.status === 'dependent_indeterminate_preserved'));
    assert.ok(list(cooperativeRun, 'com.rebanhosync.c02.run'));
    const tracked = JSON.parse(readFileSync(path.join(root, `${cooperativeRun}.json`), 'utf8'));
    const proofFile = path.join(root, `${cooperativeRun}.${tracked.proofToken}.done`);
    writeFileSync(path.join(cooperativeDir, 'stop'), 'stop');
    for (let i = 0; i < 160 && !existsSync(proofFile); i++) await new Promise(resolve => setTimeout(resolve, 250));
    if (!existsSync(proofFile)) {
      let state = 'status_unavailable';
      try { state = JSON.parse(readFileSync(`${proofFile}.status`, 'utf8')).state; } catch {}
      throw Error(`COMPLETION_PROOF_ABSENT:${state}`);
    }
    const completed = await recoverV3Runs(docker, local.fingerprint);
    assert.ok(completed.some(x => x.name === `${cooperativeRun}.json` && x.status === 'recovered'));
    assert.equal(list(cooperativeRun, 'com.rebanhosync.c02.run'), '');
    assert.equal(docker(['inspect','--format','{{.Id}}',external]), external);
  } finally {
    let cooperativeGuardAlive = false;
    if (!managedDependentPid) managedDependentPid = Number(managedOutput.match(/READY\s+(\d+)/)?.[1]) || undefined;
    if (!managedRun && orphanDir) { try { managedRun = JSON.parse(readFileSync(path.join(orphanDir, 'run.json'), 'utf8')).runId; } catch {} }
    if (dependentPid) { try { process.kill(dependentPid); } catch {} }
    if (managedDependentPid) { try { process.kill(managedDependentPid); } catch {} }
    if (cooperativeDir && existsSync(cooperativeDir)) {
      writeFileSync(path.join(cooperativeDir, 'stop'), 'stop');
      if (!cooperativeRun) { try { cooperativeRun = JSON.parse(readFileSync(path.join(cooperativeDir, 'run.json'), 'utf8')).runId; } catch {} }
      if (!cooperativeGuard) { try { cooperativeGuard = Number(readFileSync(path.join(cooperativeDir, 'guard-pid'), 'utf8')); } catch {} }
      // Give the exact owned guard and its child a chance to exit before cleanup.
      for (let i = 0; cooperativeGuard && i < 30; i++) {
        try { process.kill(cooperativeGuard, 0); } catch { break; }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      if (cooperativeGuard) { try { process.kill(cooperativeGuard, 0); cooperativeGuardAlive = true; } catch {} }
    }
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    for (const id of [ids[0], ids[1], ids[3]]) cleanupV3Http(docker, id, null, 'rebanhosync.v3.sql.run');
    for (const id of [ids[2], ids[4]]) cleanupV3Http(docker, id, null, 'com.rebanhosync.c02.run');
    if (managedRun) cleanupV3Http(docker, managedRun, null, 'com.rebanhosync.c02.run');
    if (cooperativeRun && !cooperativeGuardAlive) cleanupV3Http(docker, cooperativeRun, null, 'com.rebanhosync.c02.run');
    if (external) docker(['rm','--volumes',external]);
    if (!cooperativeGuardAlive) rmSync(root, { recursive:true, force:true });
    else throw Error(`COOPERATIVE_GUARD_STILL_ACTIVE:${root}`);
  }
});
