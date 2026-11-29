import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [container, endpoint, directory] = process.argv.slice(2);
if (container === '--synthetic-fail') throw Error('SYNTHETIC_CHILD_FAILURE');
if (container === '--synthetic-exit') await delay(100);
else if (container === '--synthetic-wait') {
  writeFileSync(path.join(directory, 'cooperative-ready'), String(process.pid));
  while (!existsSync(path.join(directory, 'stop'))) await delay(100);
}
else while (!existsSync(path.join(directory, 'stop'))) {
  try {
    execFileSync('docker', ['--host', endpoint, 'exec', container, 'pg_isready', '-U', 'postgres'], { stdio:'ignore' });
    writeFileSync(path.join(directory, 'cooperative-ready'), String(process.pid));
  } catch { /* The isolated PostgreSQL may still be starting. */ }
  await delay(200);
}
