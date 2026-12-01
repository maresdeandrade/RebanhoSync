import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { beginV3Run } from './helpers/v3-run-registry.mjs';

const [run, fingerprint, directory] = process.argv.slice(2);
const owner = await beginV3Run(run, 'c02', fingerprint);
owner.dependency(1);
const proof = owner.completionProof();
const guard = spawn(process.execPath, ['scripts/codex/c02-child-guard.mjs', proof.path, run, proof.token,
  'tests/codex/c02-cooperative-child.fixture.mjs', '--synthetic-wait', '-', directory], { detached:true, stdio:['ignore','pipe','pipe'], windowsHide:true });
writeFileSync(path.join(directory, 'guard-pid'), String(guard.pid));
try {
  for (let i = 0; i < 150 && !existsSync(path.join(directory, 'cooperative-ready')); i++) await delay(200);
  if (!existsSync(path.join(directory, 'cooperative-ready'))) throw Error('COOPERATIVE_CHILD_NOT_READY');
  process.stdout.write('READY\n');
  await new Promise((resolve, reject) => guard.once('close', code => code === 0 ? resolve() : reject(Error('GUARD_FAILED'))));
} finally { await owner.finish(false); }
