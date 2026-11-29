import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withManagedC02 } from '../../scripts/codex/run-sanitario-c02-disposable.mjs';

const artifactDir = process.argv[2];
const cooperative = process.argv[3] === 'cooperative';
await withManagedC02({ scope: 'p11', artifactDir, run: async ({ container, dockerHost, completionProof, runId }) => {
  if (cooperative) {
    const proof = completionProof();
    const guard = spawn(process.execPath, ['scripts/codex/c02-child-guard.mjs', proof.path, runId, proof.token,
      'tests/codex/c02-cooperative-child.fixture.mjs', container, dockerHost, artifactDir], { detached:true, stdio:['ignore','pipe','pipe'], windowsHide:true });
    writeFileSync(path.join(artifactDir, 'guard-pid'), String(guard.pid));
    const ready = path.join(artifactDir, 'cooperative-ready');
    try {
      for (let i = 0; i < 150 && !existsSync(ready); i++) await delay(200);
      if (!existsSync(ready)) throw Error('COOPERATIVE_CHILD_NOT_READY');
      process.stdout.write(`READY ${guard.pid}\n`);
      await new Promise((resolve, reject) => guard.once('close', code => code === 0 ? resolve() : reject(Error('GUARD_FAILED'))));
    } catch (error) { guard.kill(); throw error; }
    return;
  }
  const ready = path.join(artifactDir, 'child-ready');
  const script = `const {execFileSync}=require('node:child_process');const{writeFileSync}=require('node:fs');setInterval(()=>{try{execFileSync('docker',['--host',${JSON.stringify(dockerHost)},'exec',${JSON.stringify(container)},'pg_isready','-U','postgres'],{stdio:'ignore'});writeFileSync(${JSON.stringify(ready)},'ready')}catch{}},300)`;
  const child = spawn(process.execPath, ['-e', script], { detached:true, stdio:'ignore', windowsHide:true });
  child.unref();
  try {
    for (let i = 0; i < 100 && !existsSync(ready); i++) await delay(200);
    if (!existsSync(ready)) throw Error('DEPENDENT_NOT_READY');
    process.stdout.write(`READY ${child.pid}\n`);
  } catch (error) { child.kill(); throw error; }
  await new Promise(() => {});
} });
