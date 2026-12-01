// Short-lived supervisor: proof is written only after the child exits successfully.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCompletionProofPath } from '../../tests/codex/helpers/v3-run-registry.mjs';

const [proofFile, runId, token, script, ...args] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const allowed = new Set([
  path.join(root, 'tests/codex/sanitario-c02-p11.local.mjs'),
  path.join(root, 'tests/codex/c02-cooperative-child.fixture.mjs'),
]);
if (!uuid.test(runId ?? '') || !uuid.test(token ?? '') || !isCompletionProofPath(runId, token, proofFile) || !allowed.has(path.resolve(script ?? ''))) throw Error('C02_GUARD_INPUT_INVALID');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const child = spawn(process.execPath, [script, ...args], { cwd:root, stdio:['ignore','pipe','pipe'], windowsHide:true });
const statusFile = `${proofFile}.status`;
writeFileSync(statusFile, JSON.stringify({ guardPid:process.pid, childPid:child.pid, state:'running' }), { mode:0o600 });
let stdout = '', stderr = '', overflow = false;
for (const [stream, append] of [[child.stdout, chunk => { stdout += chunk; }], [child.stderr, chunk => { stderr += chunk; }]]) {
  stream.setEncoding('utf8');
  stream.on('data', chunk => { append(chunk); if (stdout.length + stderr.length > 4 * 1024 * 1024 && !overflow) { overflow = true; child.kill(); } });
}
child.once('error', () => { writeFileSync(statusFile, JSON.stringify({ guardPid:process.pid, state:'spawn_failed' }), { mode:0o600 }); process.exitCode = 1; });
child.once('close', (code, signal) => {
  writeFileSync(statusFile, JSON.stringify({ guardPid:process.pid, childPid:child.pid, state:'exited', code, signal, overflow }), { mode:0o600 });
  if (code === 0 && !signal && !overflow) writeFileSync(proofFile, `${runId}:${token}`, { flag:'wx', mode:0o600 });
  process.stdout.write(stdout); process.stderr.write(stderr);
  process.exitCode = code === 0 && !signal && !overflow ? 0 : 1;
});
