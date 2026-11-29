import { lstatSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const lines = value => value.split(/\r?\n/).filter(Boolean);

export function requireLocalImages(docker, images) {
  const available = new Set(lines(docker(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'])));
  const missing = [...new Set(images)].filter(image => !available.has(image));
  if (missing.length) throw Error(`Imagens locais ausentes. Prepare somente as necessárias: ${missing.map(image => `docker pull ${image}`).join('; ')}`);
}

export function finishV3Http(docker, run, network, directory, failure) {
  let cleanupFailure;
  try {
    cleanupV3Http(docker, run, network);
    if (directory) {
      if (realpathSync(path.dirname(directory)) !== realpathSync(tmpdir()) || !/^rebanhosync-v3-http-[a-zA-Z0-9]+$/.test(path.basename(directory))) throw Error('UNSAFE_TEMP_DIRECTORY');
      if (!lstatSync(directory).isDirectory() || readFileSync(path.join(directory, '.v3-owner'), 'utf8') !== run) throw Error('UNSAFE_TEMP_DIRECTORY');
      rmSync(directory, { recursive: true, force: true });
    }
  } catch (error) { cleanupFailure = error; }
  if (failure && cleanupFailure) throw new AggregateError([failure, cleanupFailure], 'V3_HTTP_EXECUTION_AND_CLEANUP_FAILED');
  if (cleanupFailure) throw cleanupFailure;
  if (failure) throw failure;
}

export function finishV3Sql(docker, run, failure) {
  let cleanupFailure;
  try { cleanupV3Http(docker, run, null, 'rebanhosync.v3.sql.run'); }
  catch (error) { cleanupFailure = error; }
  if (failure && cleanupFailure) throw new AggregateError([failure, cleanupFailure], 'V3_SQL_EXECUTION_AND_CLEANUP_FAILED');
  if (cleanupFailure) throw cleanupFailure;
  if (failure) throw failure;
}

export function cleanupV3Http(docker, run, expectedNetwork, label = 'rebanhosync.v3.http.run') {
  if (!['rebanhosync.v3.http.run', 'rebanhosync.v3.sql.run', 'com.rebanhosync.c02.run'].includes(label)) throw Error('INVALID_RUN_LABEL');
  const containerFormat = `{"id":{{json .Id}},"run":{{json (index .Config.Labels "${label}")}},"mounts":{{json .Mounts}}}`;
  const networkFormat = `{"id":{{json .Id}},"name":{{json .Name}},"run":{{json (index .Labels "${label}")}}}`;
  const errors = [];
  const select = ['--no-trunc', '--filter', `label=${label}=${run}`, '--format', '{{.ID}}'];
  for (const id of lines(docker(['ps', '-a', ...select]))) {
    try {
      const owned = JSON.parse(docker(['inspect', '--format', containerFormat, id]));
      if (owned.id !== id || owned.run !== run) throw Error('CONTAINER_OWNERSHIP_MISMATCH');
      if (label === 'com.rebanhosync.c02.run' && (!Array.isArray(owned.mounts) || owned.mounts.length !== 0)) throw Error('C02_MOUNTS_NOT_EMPTY');
      docker(['rm', '--force', '--volumes', id]);
    } catch (error) { errors.push(error); }
  }
  for (const id of expectedNetwork ? lines(docker(['network', 'ls', ...select])) : []) {
    try {
      const owned = JSON.parse(docker(['network', 'inspect', '--format', networkFormat, id]));
      if (owned.id !== id || owned.run !== run || owned.name !== expectedNetwork) throw Error('NETWORK_OWNERSHIP_MISMATCH');
      docker(['network', 'rm', id]);
    } catch (error) { errors.push(error); }
  }
  if (lines(docker(['ps', '-a', ...select])).length || (expectedNetwork && lines(docker(['network', 'ls', ...select])).length)) errors.push(Error('RESOURCES_REMAIN'));
  if (errors.length) throw new AggregateError(errors, 'V3_HTTP_CLEANUP_FAILED');
}
