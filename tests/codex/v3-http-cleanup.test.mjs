import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanupV3Http } from './helpers/v3-http-cleanup.mjs';
import * as lifecycle from './helpers/v3-http-cleanup.mjs';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('owned temporary directory is removed after cleanup; both failures remain observable', () => {
  assert.equal(typeof lifecycle.finishV3Http, 'function');
  const dir = mkdtempSync(path.join(tmpdir(), 'rebanhosync-v3-http-'));
  writeFileSync(path.join(dir, 'fixture'), 'temporary');
  writeFileSync(path.join(dir, '.v3-owner'), 'run-1');
  const emptyDocker = () => '';
  try {
    lifecycle.finishV3Http(emptyDocker, 'run-1', 'network', dir);
    assert.equal(existsSync(dir), false);
    const failedDir = mkdtempSync(path.join(tmpdir(), 'rebanhosync-v3-http-'));
    const failure = new Error('test failed');
    try {
      assert.throws(() => lifecycle.finishV3Http(() => { throw Error('daemon failed'); }, 'run-1', 'network', failedDir, failure), error =>
        error instanceof AggregateError && error.errors.includes(failure) && error.errors.some(e => e.message === 'daemon failed'));
      assert.equal(existsSync(failedDir), true);
    } finally { rmSync(failedDir, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('missing images are reported before provisioning with an exact preparation command', () => {
  assert.equal(typeof lifecycle.requireLocalImages, 'function');
  const docker = () => 'registry/a:v1\n';
  assert.throws(() => lifecycle.requireLocalImages(docker, ['registry/a:v1', 'registry/b:v2']), error =>
    error.message.includes('registry/b:v2') && error.message.includes('docker pull registry/b:v2') && !error.message.includes('docker pull registry/a:v1'));
});

test('SQL cleanup preserves both the test failure and cleanup failure', () => {
  assert.equal(typeof lifecycle.finishV3Sql, 'function');
  const failure = Error('SQL failure');
  assert.throws(() => lifecycle.finishV3Sql(() => { throw Error('daemon unavailable'); }, 'sql-run', failure), error =>
    error instanceof AggregateError && error.errors.includes(failure) && error.errors.some(e => e.message === 'daemon unavailable'));
});

test('removes only this run containers and its empty network, even after partial creation', () => {
  const resources = new Map([['own', 'run-1'], ['other', 'run-2']]);
  let network = true;
  const docker = args => {
    if (args[0] === 'ps') return [...resources].filter(([, run]) => run === 'run-1').map(([id]) => id).join('\n');
    if (args[0] === 'inspect') return JSON.stringify({ id: args.at(-1), run: resources.get(args.at(-1)) });
    if (args[0] === 'rm') { resources.delete(args.at(-1)); return ''; }
    if (args[0] === 'network' && args[1] === 'ls') return network ? 'net' : '';
    if (args[0] === 'network' && args[1] === 'inspect') return JSON.stringify({ id: 'net', name: 'net', run: 'run-1' });
    if (args[0] === 'network' && args[1] === 'rm') { network = false; return ''; }
    throw Error(`unexpected ${args}`);
  };
  cleanupV3Http(docker, 'run-1', 'net');
  assert.deepEqual([...resources.keys()], ['other']);
  assert.equal(network, false);
});

test('preserves a mismatched container and reports failure', () => {
  let removed = false;
  const docker = args => {
    if (args[0] === 'ps') return 'other';
    if (args[0] === 'inspect') return JSON.stringify({ id: 'other', run: 'another-run' });
    if (args[0] === 'network' && args[1] === 'ls') return '';
    if (args[0] === 'rm') { removed = true; return ''; }
    throw Error('unexpected command');
  };
  assert.throws(() => cleanupV3Http(docker, 'run-1', 'net'), /V3_HTTP_CLEANUP_FAILED/);
  assert.equal(removed, false);
});

test('supports a separate SQL run label without touching networks', () => {
  let exists = true;
  const docker = args => {
    if (args[0] === 'ps') {
      assert.ok(args.includes('label=rebanhosync.v3.sql.run=sql-run'));
      return exists ? 'sql-id' : '';
    }
    if (args[0] === 'inspect') return JSON.stringify({ id: 'sql-id', run: 'sql-run' });
    if (args[0] === 'rm') { exists = false; return ''; }
    throw Error('network operations must not run for SQL');
  };
  cleanupV3Http(docker, 'sql-run', null, 'rebanhosync.v3.sql.run');
  assert.equal(exists, false);
});

test('reports a removal failure and leaves the surviving resource visible', () => {
  let exists = true;
  const docker = args => {
    if (args[0] === 'ps') return exists ? 'own' : '';
    if (args[0] === 'inspect') return JSON.stringify({ id: 'own', run: 'run-1' });
    if (args[0] === 'rm') throw Error('daemon refused removal');
    if (args[0] === 'network' && args[1] === 'ls') return '';
    throw Error('unexpected command');
  };
  assert.throws(() => cleanupV3Http(docker, 'run-1', 'net'), /V3_HTTP_CLEANUP_FAILED/);
  assert.equal(exists, true);
});

test('cleanup is idempotent when resources are already absent', () => {
  const docker = args => {
    if (args[0] === 'ps' || (args[0] === 'network' && args[1] === 'ls')) return '';
    throw Error('unexpected operation');
  };
  cleanupV3Http(docker, 'run-1', 'net');
  cleanupV3Http(docker, 'run-1', 'net');
});

test('C02 recovery refuses a container with unexpected mounts', () => {
  let removed = false;
  const docker = args => {
    if (args[0] === 'ps') return 'owned';
    if (args[0] === 'inspect') return JSON.stringify({ id:'owned', run:'run-1', mounts:[{ Type:'volume' }] });
    if (args[0] === 'rm') { removed = true; return ''; }
    throw Error('unexpected command');
  };
  assert.throws(() => cleanupV3Http(docker, 'run-1', null, 'com.rebanhosync.c02.run'), /V3_HTTP_CLEANUP_FAILED/);
  assert.equal(removed, false);
});
