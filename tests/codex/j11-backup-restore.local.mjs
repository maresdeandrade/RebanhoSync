// Restore only a named local backup into a new, managed disposable database.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createReadStream, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { withManagedC02 } from '../../scripts/codex/run-sanitario-c02-disposable.mjs';

const backup = process.env.J11_RESTORE_BACKUP;
const expected = process.env.J11_RESTORE_COUNTS ? JSON.parse(process.env.J11_RESTORE_COUNTS) : {animais:37,lotes:15,pastos:18,eventos:20,reproducao:0,migrations:90};
test('restore the current local backup into an isolated database', { skip: !backup, timeout: 300000 }, async () => {
  const root = resolve(process.env.LOCALAPPDATA, 'RebanhoSync', 'jornadas', 'backups');
  assert(resolve(backup).toLowerCase().startsWith(root.toLowerCase() + '\\'), 'BACKUP_PATH_OUTSIDE_ROOT');
  let outcome;
  await withManagedC02({ scope:'p11', enableCron:true, cronDatabase:'j11_restore', run:async ({ container, port, dockerHost }) => {
    try {
      const admin = new pg.Client({host:'127.0.0.1',port,user:'supabase_admin',database:'rebanhosync_c02_p11'});
      await admin.connect();
      try {
        await admin.query('alter role postgres superuser');
        const roles = [...readFileSync(resolve(backup,'globals.sql'),'utf8').matchAll(/^CREATE ROLE ([a-z_][a-z0-9_]*);$/gm)].map(match => match[1]);
        for (const role of roles) {
          if (!(await admin.query('select 1 from pg_roles where rolname=$1',[role])).rowCount) await admin.query(`create role "${role}"`);
        }
        await admin.query('create database j11_restore template template0');
      }
      finally { await admin.end(); }
      const child = spawn('docker',['--host',dockerHost,'exec','-i',container,'pg_restore','--no-owner','--no-acl','--exit-on-error','-U','postgres','-d','j11_restore'],{stdio:['pipe','ignore','pipe']});
      let errorText = '';
      child.stderr.on('data', chunk => { errorText += chunk.toString(); });
      const input = createReadStream(resolve(backup,'postgres.dump'));
      let inputFailed = false;
      input.once('error', () => { inputFailed = true; child.stdin.destroy(); });
      child.stdin.on('error', () => { /* Wait for the child to exit before cleanup. */ });
      input.pipe(child.stdin);
      const code = await new Promise(ok => { child.once('error',() => ok(null)); child.once('close',ok); });
      if (inputFailed || code !== 0) { outcome = { ok:false, reason:inputFailed ? 'BACKUP_READ_FAILED' : errorText.split(/\r?\n/).find(line => line.startsWith('pg_restore: error:')) ?? `EXIT_${code}` }; return; }
      const restored = new pg.Client({host:'127.0.0.1',port,user:'postgres',database:'j11_restore'});
      await restored.connect();
      try {
        const counts = (await restored.query('select (select count(*)::int from public.animais) animais,(select count(*)::int from public.lotes) lotes,(select count(*)::int from public.pastos) pastos,(select count(*)::int from public.eventos) eventos,(select count(*)::int from public.eventos_reproducao) reproducao,(select count(*)::int from supabase_migrations.schema_migrations) migrations')).rows[0];
        const facts = expected.reproducao === 7 ? (await restored.query("select a.identificacao,r.tipo,coalesce(r.payload->>'resultado','-') as resultado,e.payload->>'occurrence_date' as dia from public.eventos e join public.eventos_reproducao r on r.evento_id=e.id join public.animais a on a.id=e.animal_id order by a.identificacao,e.occurred_at")).rows : [];
        outcome = { ok:true, counts, facts };
      } finally { await restored.end(); }
    } catch { outcome = {ok:false,reason:'RESTORE_PROCESS_FAILED'}; }
  }});
  assert(outcome?.ok, `RESTORE_FAILED: ${outcome?.reason ?? 'unknown'}`);
  assert.deepEqual(outcome.counts,expected);
  if (expected.reproducao === 7) assert.deepEqual(outcome.facts,[
    {identificacao:'J07-MAT-001',tipo:'cobertura',resultado:'-',dia:'2026-09-01'},
    {identificacao:'J07-MAT-001',tipo:'diagnostico',resultado:'positivo',dia:'2026-10-15'},
    {identificacao:'J07-MAT-002',tipo:'IA',resultado:'-',dia:'2026-09-12'},
    {identificacao:'J07-MAT-002',tipo:'diagnostico',resultado:'positivo',dia:'2026-10-25'},
    {identificacao:'J07-MAT-003',tipo:'cobertura',resultado:'-',dia:'2026-08-01'},
    {identificacao:'J07-MAT-003',tipo:'diagnostico',resultado:'negativo',dia:'2026-09-10'},
    {identificacao:'J07-MAT-004',tipo:'cobertura',resultado:'-',dia:'2026-10-01'},
  ]);
});
