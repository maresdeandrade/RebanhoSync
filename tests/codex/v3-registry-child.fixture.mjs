import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { beginV3Run } from './helpers/v3-run-registry.mjs';
const [run, fingerprint, endpoint, mode] = process.argv.slice(2);
const kind = mode.startsWith('c02') ? 'c02' : 'sql';
const owner = await beginV3Run(run, kind, fingerprint);
owner.uncertain(true);
const args = ['--host', endpoint, 'run', '--detach', '--rm', '--pull=never', '--restart=no', '--network', 'none',
  '--label', `${kind === 'c02' ? 'com.rebanhosync.c02.run' : 'rebanhosync.v3.sql.run'}=${run}`,
  '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', ...(kind === 'c02' ? ['--env','PGDATA=/var/lib/postgresql/c02-data'] : []),
  'public.ecr.aws/supabase/postgres:17.6.1.167', ...(kind === 'c02' ? ['postgres','-D','/var/lib/postgresql/c02-data'] : [])];
if (mode === 'partial') {
  owner.dependency(1);
  const child = spawn('docker', args, { stdio: 'ignore' });
  child.once('error', () => process.exit(1));
  child.once('spawn', () => process.stdout.write('READY\n'));
} else {
  const container = execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  if (mode !== 'late') owner.uncertain(false);
  if (mode === 'c02-dependent') {
    owner.dependency(1);
    const ready = path.join(process.env.REBANHOSYNC_V3_REGISTRY_DIR, `${run}.child-ready`);
    const script = `const {execFileSync}=require('node:child_process');const{writeFileSync}=require('node:fs');setInterval(()=>{try{execFileSync('docker',['--host',${JSON.stringify(endpoint)},'exec',${JSON.stringify(container)},'pg_isready','-U','postgres'],{stdio:'ignore'});writeFileSync(${JSON.stringify(ready)},'ready')}catch{}},300)`;
    const child = spawn(process.execPath, ['-e', script], { detached:true, stdio:'ignore', windowsHide:true });
    child.unref();
    try {
      for (let i = 0; i < 100 && !existsSync(ready); i++) await delay(200);
      if (!existsSync(ready)) throw Error('DEPENDENT_NOT_READY');
      process.stdout.write(`READY ${child.pid}\n`);
    } catch (error) { child.kill(); throw error; }
  } else process.stdout.write('READY\n');
}
setInterval(() => {}, 1000);
