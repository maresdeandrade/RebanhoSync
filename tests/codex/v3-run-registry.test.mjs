import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(tmpdir(), 'v3-registry-test-'));
process.env.REBANHOSYNC_V3_REGISTRY_DIR = root;
const { beginV3Run, localContext, recoverV3Runs } = await import('./helpers/v3-run-registry.mjs');
const fingerprint = 'a'.repeat(64);
let retainRoot = false;
const docker = args => {
  if (args[0] === 'ps' || (args[0] === 'network' && args[1] === 'ls')) return '';
  throw Error('unexpected Docker call');
};
after(() => { if (!retainRoot) rmSync(root, { recursive: true, force: true }); });

test('captures a local endpoint and refuses a remote daemon', () => {
  let endpoint = 'unix:///tmp/docker-local.sock';
  const context = localContext(args => args[1] === 'show' ? 'local' : endpoint);
  endpoint = 'tcp://example.invalid:2375';
  assert.equal(context.endpoint, 'unix:///tmp/docker-local.sock');
  assert.throws(() => localContext(args => args[1] === 'show' ? 'remote' : endpoint), /V3_LOCAL_DOCKER_CONTEXT_REQUIRED/);
});

test('active owner remains protected; abandoned run is recovered idempotently', async () => {
  const owner = await beginV3Run(randomUUID(), 'sql', fingerprint);
  assert.equal((await recoverV3Runs(docker, fingerprint))[0].status, 'active_or_busy_preserved');
  await owner.finish(false);
  assert.equal((await recoverV3Runs(docker, fingerprint))[0].status, 'recovered');
  assert.deepEqual(await recoverV3Runs(docker, fingerprint), []);
});

test('a duplicate run identifier cannot replace an active ownership record', async () => {
  const id = randomUUID();
  const first = await beginV3Run(id, 'sql', fingerprint);
  try {
    await assert.rejects(beginV3Run(id, 'sql', fingerprint), /EEXIST/);
    const results = await recoverV3Runs(docker, fingerprint);
    assert.equal(results.find(x => x.name === `${id}.json`).status, 'active_or_busy_preserved');
  } finally { await first.finish(true); }
});

test('C02 owner is recoverable after abandonment using only its run label', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'c02', fingerprint);
  await owner.finish(false);
  const results = await recoverV3Runs(docker, fingerprint);
  assert.equal(results.find(x => x.name === `${id}.json`).status, 'recovered');
});

test('interrupted Docker operation stays recorded for later reconciliation', async () => {
  const owner = await beginV3Run(randomUUID(), 'sql', fingerprint);
  owner.uncertain(true);
  await owner.finish(false);
  assert.equal((await recoverV3Runs(docker, fingerprint))[0].status, 'reconciled_pending_late_creation');
  assert.equal((await recoverV3Runs(docker, fingerprint))[0].status, 'reconciled_pending_late_creation');
  assert.equal(readdirSync(root).filter(x => x.endsWith('.json')).length, 1);
});

test('finish cannot discard a record while a Docker operation is indeterminate', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'sql', fingerprint);
  owner.uncertain(true);
  await owner.finish(true);
  assert.equal(existsSync(path.join(root, `${id}.json`)), true);
  let exists = false;
  const lateDocker = args => {
    if (args[0] === 'ps') return exists ? 'late-container' : '';
    if (args[0] === 'inspect') return JSON.stringify({ id:'late-container', run:id });
    if (args[0] === 'rm') { exists = false; return ''; }
    throw Error('unexpected Docker call');
  };
  const result = await recoverV3Runs(lateDocker, fingerprint);
  assert.equal(result.find(x => x.name === `${id}.json`).status, 'reconciled_pending_late_creation');
  exists = true;
  await recoverV3Runs(lateDocker, fingerprint);
  assert.equal(exists, false);
  assert.equal(existsSync(path.join(root, `${id}.json`)), true);
});

test('a surviving dependent blocks recovery even after its owner releases the lock', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'c02', fingerprint);
  owner.dependency(1);
  await owner.finish(true);
  const result = await recoverV3Runs(docker, fingerprint);
  assert.equal(result.find(x => x.name === `${id}.json`).status, 'dependent_indeterminate_preserved');
  assert.equal(existsSync(path.join(root, `${id}.json`)), true);
});

test('a verified completion proof permits recovery of a previously active C02 dependent', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'c02', fingerprint);
  owner.dependency(1);
  assert.equal(typeof owner.completionProof, 'function');
  const proof = owner.completionProof();
  await owner.finish(false);
  let results = await recoverV3Runs(docker, fingerprint);
  assert.equal(results.find(x => x.name === `${id}.json`).status, 'dependent_indeterminate_preserved');
  writeFileSync(proof.path, `${id}:${proof.token}`, { flag:'wx' });
  results = await recoverV3Runs(docker, fingerprint);
  assert.equal(results.find(x => x.name === `${id}.json`).status, 'recovered');
  assert.equal(existsSync(proof.path), false);
});

test('the C02 guard creates a verifiable proof only after a successful child exit', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'c02', fingerprint);
  owner.dependency(1);
  const proof = owner.completionProof();
  execFileSync(process.execPath, ['scripts/codex/c02-child-guard.mjs', proof.path, id, proof.token,
    'tests/codex/c02-cooperative-child.fixture.mjs', '--synthetic-exit'], { env:{ ...process.env, REBANHOSYNC_V3_REGISTRY_DIR:root }, stdio:'pipe' });
  await owner.finish(false);
  const result = await recoverV3Runs(docker, fingerprint);
  assert.equal(result.find(x => x.name === `${id}.json`).status, 'recovered');
});

test('the C02 guard does not certify a child that exits with an error', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'c02', fingerprint);
  owner.dependency(1);
  const proof = owner.completionProof();
  try {
    assert.throws(() => execFileSync(process.execPath, ['scripts/codex/c02-child-guard.mjs', proof.path, id, proof.token,
      'tests/codex/c02-cooperative-child.fixture.mjs', '--synthetic-fail'], { env:{ ...process.env, REBANHOSYNC_V3_REGISTRY_DIR:root }, stdio:'pipe' }));
    assert.equal(existsSync(proof.path), false);
  } finally { await owner.finish(false); }
  const report = await recoverV3Runs(docker, fingerprint);
  assert.equal(report.find(x => x.name === `${id}.json`).status, 'dependent_indeterminate_preserved');
});

test('a guard survives owner death and permits recovery after its child exits normally', { timeout: 45000 }, async () => {
  const id = randomUUID(), directory = path.join(root, 'guard-owner'); mkdirSync(directory);
  const child = spawn(process.execPath, ['tests/codex/c02-guard-owner.fixture.mjs', id, fingerprint, directory],
    { env:{ ...process.env, REBANHOSYNC_V3_REGISTRY_DIR:root }, stdio:['ignore','pipe','pipe'] });
  let proof, recovered = false;
  try {
    const [ready] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error('OWNER_EXITED_EARLY'); })]);
    assert.match(ready.toString(), /READY/);
    const record = JSON.parse(readFileSync(path.join(root, `${id}.json`), 'utf8'));
    proof = path.join(root, `${id}.${record.proofToken}.done`);
    child.kill('SIGKILL'); await once(child, 'exit');
    let report = await recoverV3Runs(docker, fingerprint);
    assert.equal(report.find(x => x.name === `${id}.json`).status, 'dependent_indeterminate_preserved');
    writeFileSync(path.join(directory, 'stop'), 'stop');
    for (let i = 0; i < 100 && !existsSync(proof); i++) await new Promise(resolve => setTimeout(resolve, 100));
    if (!existsSync(proof)) {
      let status = 'unavailable';
      try {
        const detail = JSON.parse(readFileSync(`${proof}.status`, 'utf8'));
        const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
        status = `${detail.state}:guardAlive=${alive(detail.guardPid)}:childAlive=${alive(detail.childPid)}`;
      } catch {}
      throw Error(`GUARD_PROOF_ABSENT:${status}`);
    }
    report = await recoverV3Runs(docker, fingerprint);
    assert.equal(report.find(x => x.name === `${id}.json`).status, 'recovered');
    recovered = true;
  } finally {
    writeFileSync(path.join(directory, 'stop'), 'stop');
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    if (proof && !recovered) { retainRoot = true; console.error(`PRESERVED_SYNTHETIC_GUARD_DIAGNOSTICS:${directory}`); }
  }
});

test('recovery removes only a temporary directory carrying its ownership marker', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'http', fingerprint);
  mkdirSync(owner.record.directory);
  writeFileSync(path.join(owner.record.directory, '.v3-owner'), id);
  const directory = owner.record.directory;
  await owner.finish(false);
  const results = await recoverV3Runs(docker, fingerprint);
  assert.equal(results.find(x => x.name === `${id}.json`).status, 'recovered');
  assert.equal(existsSync(directory), false);
});

test('recovery preserves an unknown or invalid ledger entry', async () => {
  const id = randomUUID();
  writeFileSync(path.join(root, `${id}.json`), JSON.stringify({ id, version: 1, machine: 'foreign' }));
  const results = await recoverV3Runs(docker, fingerprint);
  assert.equal(results.find(x => x.name === `${id}.json`).status, 'unknown_owner_preserved');
  assert.equal(existsSync(path.join(root, `${id}.json`)), true);
});

test('legacy records without dependent tracking are preserved', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'sql', fingerprint);
  const legacy = { ...owner.record, version: 1 }; delete legacy.dependents;
  writeFileSync(path.join(root, `${id}.json`), JSON.stringify(legacy));
  await owner.finish(false);
  const result = await recoverV3Runs(docker, fingerprint);
  assert.equal(result.find(x => x.name === `${id}.json`).status, 'unknown_owner_preserved');
  assert.equal(existsSync(path.join(root, `${id}.json`)), true);
});

test('recovery does not remove a directory without its ownership marker', async () => {
  const id = randomUUID();
  const owner = await beginV3Run(id, 'http', fingerprint);
  const directory = owner.record.directory;
  mkdirSync(directory);
  try {
    await owner.finish(false);
    const results = await recoverV3Runs(docker, fingerprint);
    assert.equal(results.find(x => x.name === `${id}.json`).status, 'cleanup_failed_preserved');
    assert.equal(existsSync(directory), true);
  } finally { rmSync(directory, { recursive:true, force:true }); }
});
