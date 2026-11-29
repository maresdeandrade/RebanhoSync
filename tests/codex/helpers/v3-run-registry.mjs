import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { cleanupV3Http } from './v3-http-cleanup.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const root = process.env.REBANHOSYNC_V3_REGISTRY_DIR || path.join(process.env.LOCALAPPDATA || path.join(homedir(), '.local', 'share'), 'RebanhoSync', 'docker-v3-runs');
if (!path.isAbsolute(root)) throw Error('V3_REGISTRY_PATH_MUST_BE_ABSOLUTE');
function machineIdentity() {
  let identity;
  if (process.platform === 'win32') {
    const result = execFileSync('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding:'utf8', stdio:['ignore','pipe','pipe'] });
    identity = result.match(/MachineGuid\s+REG_\w+\s+(\S+)/i)?.[1];
  } else {
    try { identity = readFileSync('/etc/machine-id', 'utf8').trim(); } catch { /* Unknown hosts cannot safely adopt a ledger. */ }
  }
  if (!identity) throw Error('V3_HOST_IDENTITY_UNAVAILABLE');
  return createHash('sha256').update(`${identity}\0${hostname()}\0${homedir()}`).digest('hex');
}
let machine;
const getMachine = () => (machine ??= machineIdentity());
const close = server => new Promise(resolve => server.close(resolve));
function listen(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer(socket => socket.destroy());
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => { server.removeListener('error', reject); resolve(server); });
  });
}
function recordPath(id) { return path.join(root, `${id}.json`); }
function proofPath(id, token) { return path.join(root, `${id}.${token}.done`); }
export function isCompletionProofPath(id, token, candidate) {
  return uuid.test(id ?? '') && uuid.test(token ?? '') && typeof candidate === 'string' && path.resolve(candidate) === path.resolve(proofPath(id, token));
}
function writeRecord(record) {
  const target = recordPath(record.id), temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
  renameSync(temp, target);
}
function validate(r, name, context) {
  if (!r || r.version !== 2 || typeof r.uncertain !== 'boolean' || !Number.isSafeInteger(r.dependents) || r.dependents < 0 || (r.proofToken !== undefined && (!uuid.test(r.proofToken) || r.kind !== 'c02')) || !Number.isSafeInteger(r.ownerPid) || r.ownerPid <= 0 || typeof r.startedAt !== 'string' || !Number.isFinite(Date.parse(r.startedAt)) || !uuid.test(r.id) || name !== `${r.id}.json` || r.machine !== getMachine() || r.context !== context || !Number.isInteger(r.port) || r.port < 1024 || r.port > 65535 || !['http','sql','c02'].includes(r.kind)) return false;
  if (r.kind !== 'http') return r.network === null && r.directory === null;
  return r.network === `rebanhosync-v3-http-${r.id.slice(0, 8)}` && r.directory === path.join(tmpdir(), `rebanhosync-v3-http-${r.id.replaceAll('-', '')}`);
}

// The endpoint is captured and pinned by the caller; unknown or remote daemons are refused.
export function localContext(docker) {
  const context = docker(['context', 'show']).trim();
  const endpoint = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', context]).trim();
  if (!/^(npipe:\/\/|unix:\/\/)/.test(endpoint) || !/^[a-zA-Z0-9_.-]+$/.test(context)) throw Error('V3_LOCAL_DOCKER_CONTEXT_REQUIRED');
  return { context, endpoint, fingerprint: createHash('sha256').update(`${context}\0${endpoint}`).digest('hex') };
}

export async function beginV3Run(id, kind, fingerprint) {
  if (!uuid.test(id) || !['http','sql','c02'].includes(kind) || !/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('V3_INVALID_RUN_IDENTITY');
  mkdirSync(root, { recursive: true });
  const identity = getMachine();
  const server = await listen(0);
  const record = { version: 2, id, kind, machine: identity, context: fingerprint, port: server.address().port,
    ownerPid: process.pid, startedAt: new Date().toISOString(), dependents: 0,
    network: kind === 'http' ? `rebanhosync-v3-http-${id.slice(0, 8)}` : null,
    directory: kind === 'http' ? path.join(tmpdir(), `rebanhosync-v3-http-${id.replaceAll('-', '')}`) : null, uncertain: false };
  try { writeFileSync(recordPath(id), JSON.stringify(record), { mode: 0o600, flag: 'wx' }); }
  catch (e) { await close(server); throw e; }
  return {
    record,
    uncertain(value) { record.uncertain = value; writeRecord(record); },
    dependency(delta) {
      if (![1, -1].includes(delta) || record.dependents + delta < 0) throw Error('V3_INVALID_DEPENDENCY_COUNT');
      record.dependents += delta; writeRecord(record);
    },
    completionProof() {
      if (record.kind !== 'c02' || record.dependents !== 1 || record.proofToken) throw Error('V3_COMPLETION_PROOF_NOT_AVAILABLE');
      record.proofToken = randomUUID(); writeRecord(record);
      return { path: proofPath(id, record.proofToken), token: record.proofToken };
    },
    async finish(cleaned) {
      try {
        if (cleaned && !record.uncertain && record.dependents === 0) {
          if (record.proofToken) {
            rmSync(`${proofPath(id, record.proofToken)}.status`, { force:true });
            rmSync(proofPath(id, record.proofToken), { force:true });
          }
          rmSync(recordPath(id));
        }
      } finally { await close(server); }
    },
  };
}

// Reconciliation retains records of interrupted Docker commands: a late resource is
// revisited on subsequent runs, and unknown/active owners are never adopted.
export async function recoverV3Runs(docker, fingerprint) {
  mkdirSync(root, { recursive: true });
  const report = [];
  for (const name of readdirSync(root).filter(n => n.endsWith('.json'))) {
    let record;
    try { record = JSON.parse(readFileSync(path.join(root, name), 'utf8')); }
    catch { report.push({ name, status: 'invalid_record_preserved' }); continue; }
    if (!validate(record, name, fingerprint)) { report.push({ name, status: 'unknown_owner_preserved' }); continue; }
    let lock;
    try { lock = await listen(record.port); }
    catch (error) { report.push({ name, status: error.code === 'EADDRINUSE' ? 'active_or_busy_preserved' : 'lock_unavailable' }); continue; }
    try {
      // A changed record must never be cleaned on a stale observation.
      const current = JSON.parse(readFileSync(path.join(root, name), 'utf8'));
      if (JSON.stringify(current) !== JSON.stringify(record)) { report.push({ name, status: 'changed_preserved' }); continue; }
      let proofFile;
      if (record.dependents > 0) {
        let proved = false;
        if (record.dependents === 1 && record.kind === 'c02' && record.proofToken) {
          proofFile = proofPath(record.id, record.proofToken);
          try { proved = lstatSync(proofFile).isFile() && readFileSync(proofFile, 'utf8') === `${record.id}:${record.proofToken}`; } catch { /* Missing or indeterminate proof is not authorization. */ }
        }
        if (!proved) { report.push({ name, status: 'dependent_indeterminate_preserved' }); continue; }
      }
      const label = record.kind === 'sql' ? 'rebanhosync.v3.sql.run' : record.kind === 'c02' ? 'com.rebanhosync.c02.run' : 'rebanhosync.v3.http.run';
      cleanupV3Http(docker, record.id, record.network, label);
      if (record.directory && existsSync(record.directory)) {
        if (!lstatSync(record.directory).isDirectory() || realpathSync(path.dirname(record.directory)) !== realpathSync(tmpdir())) throw Error('V3_TEMP_OWNERSHIP_UNPROVEN');
        if (readFileSync(path.join(record.directory, '.v3-owner'), 'utf8') !== record.id) throw Error('V3_TEMP_OWNERSHIP_UNPROVEN');
        rmSync(record.directory, { recursive: true, force: true });
      }
      if (!record.uncertain) {
        if (proofFile) { rmSync(`${proofFile}.status`, { force:true }); rmSync(proofFile, { force:true }); }
        rmSync(path.join(root, name));
      }
      report.push({ name, status: record.uncertain ? 'reconciled_pending_late_creation' : 'recovered' });
    } catch (error) {
      const candidate = error.code ?? error.message;
      const reason = typeof candidate === 'string' && /^[A-Z0-9_]{1,80}$/.test(candidate) ? candidate : 'DOCKER_OR_FILESYSTEM_ERROR';
      report.push({ name, status: 'cleanup_failed_preserved', reason });
    }
    finally { await close(lock); }
  }
  return report;
}
