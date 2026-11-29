// Opt-in integration: only resources created with this run's UUID are removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { cleanupV3Http } from './helpers/v3-http-cleanup.mjs';

const docker = args => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).trim();
test('three isolated PostgreSQL cycles leave no owned containers or networks', { skip: process.env.REBANHOSYNC_DOCKER_LIFECYCLE_TEST !== '1', timeout: 180000 }, async () => {
  for (let cycle = 0; cycle < 3; cycle++) {
    const run = randomUUID();
    const network = `rebanhosync-v3-http-${run.slice(0, 8)}`;
    const label = `rebanhosync.v3.http.run=${run}`;
    try {
      docker(['network', 'create', '--label', label, network]);
      const id = docker(['run', '--detach', '--pull=never', '--restart=no', '--network', network, '--label', label,
        '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'public.ecr.aws/supabase/postgres:17.6.1.167']);
      let ready = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        try { docker(['exec', id, 'pg_isready', '-U', 'postgres']); ready = true; break; }
        catch { await delay(200); }
      }
      assert.equal(ready, true, 'PostgreSQL did not become ready');
      assert.equal(docker(['exec', id, 'psql', '-U', 'postgres', '-d', 'postgres', '-Atc', 'select 1']), '1');
    } finally {
      cleanupV3Http(docker, run, network);
    }
  }
});

test('one run does not remove a concurrent run or an unlabelled container', { skip: process.env.REBANHOSYNC_DOCKER_LIFECYCLE_TEST !== '1', timeout: 60000 }, () => {
  const first = randomUUID(), second = randomUUID();
  let external;
  try {
    const create = extra => docker(['create', '--pull=never', '--network', 'none', ...extra,
      'public.ecr.aws/supabase/postgres:17.6.1.167']);
    create(['--label', `rebanhosync.v3.sql.run=${first}`]);
    const other = create(['--label', `rebanhosync.v3.sql.run=${second}`]);
    external = create([]);
    cleanupV3Http(docker, first, null, 'rebanhosync.v3.sql.run');
    assert.equal(docker(['inspect', '--format', '{{.Id}}', other]), other);
    assert.equal(docker(['inspect', '--format', '{{.Id}}', external]), external);
  } finally {
    cleanupV3Http(docker, first, null, 'rebanhosync.v3.sql.run');
    cleanupV3Http(docker, second, null, 'rebanhosync.v3.sql.run');
    if (external) docker(['rm', '--volumes', external]);
  }
});
