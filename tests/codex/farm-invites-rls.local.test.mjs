import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Opt-in against the isolated local J04 stack only (default API/DB: 55421/55422).
// Run with MEMBER_INVITES_RLS_SUPABASE_WORKDIR pointing at that local Supabase project.
const workdir = process.env.MEMBER_INVITES_RLS_SUPABASE_WORKDIR;
assert.ok(workdir, 'Set MEMBER_INVITES_RLS_SUPABASE_WORKDIR to the isolated local Supabase project');
const mode = process.env.MEMBER_INVITES_RLS_MODE ?? 'fixed';
assert.ok(['baseline', 'fixed'].includes(mode), 'MEMBER_INVITES_RLS_MODE must be baseline or fixed');
const status = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], {
  cwd: workdir,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
}));
const apiUrl = new URL(status.API_URL);
const dbUrl = new URL(status.DB_URL);
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(apiUrl.hostname), 'Only loopback Supabase API is allowed');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(dbUrl.hostname), 'Only loopback Supabase DB is allowed');
assert.equal(apiUrl.port, '55421', 'Refusing to use an API port other than the isolated local stack');
assert.equal(dbUrl.port, '55422', 'Refusing to use a DB port other than the isolated local stack');
assert.ok(status.ANON_KEY, 'Local anon API key missing from supabase status');

const ids = Object.fromEntries(['farmA', 'farmB', 'owner', 'manager', 'cowboy', 'outsider', 'ownerB', 'ownerInvite', 'managerInvite', 'cowboyInvite', 'farmBInvite', 'acceptInvite'].map((key) => [key, randomUUID()]));
const accounts = {};
let scratch;

function db(sql) {
  for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) {
    try {
      execFileSync('supabase', ['db', 'query', '--local', '--workdir', workdir, statement, '--output-format', 'json'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const details = error.stderr?.toString().trim();
      throw new Error(details || error.message);
    }
  }
}

async function signUp(label) {
  const email = `rls-${label}-${randomUUID()}@example.test`;
  const response = await fetch(new URL('/auth/v1/signup', apiUrl), {
    method: 'POST',
    headers: { apikey: status.ANON_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: `Local-only-${randomUUID()}-Aa9!` }),
  });
  const body = await response.json();
  assert.equal(response.ok, true, `Local Auth signup failed (${response.status}): ${body.msg ?? body.message ?? 'unknown error'}`);
  const user = body.user ?? body;
  const accessToken = body.access_token ?? body.session?.access_token;
  assert.ok(user.id && accessToken, 'Local Auth must return a user and a signed access token');
  accounts[label] = { id: user.id, email, token: accessToken };
  return accounts[label];
}

function authHeaders(account) {
  return { apikey: status.ANON_KEY, authorization: `Bearer ${account.token}` };
}

async function inviteRows(account, farmId) {
  const url = new URL('/rest/v1/farm_invites', apiUrl);
  url.searchParams.set('select', 'id,fazenda_id,role,token');
  url.searchParams.set('fazenda_id', `eq.${farmId}`);
  const response = await fetch(url, { headers: authHeaders(account) });
  assert.equal(response.ok, true, `farm_invites SELECT failed (${response.status})`);
  return response.json();
}

async function profiles(account) {
  const url = new URL('/rest/v1/user_profiles', apiUrl);
  url.searchParams.set('select', 'user_id,display_name,phone');
  const response = await fetch(url, { headers: authHeaders(account) });
  assert.equal(response.ok, true, `user_profiles SELECT failed (${response.status})`);
  return response.json();
}

async function rpc(account, name, body) {
  const response = await fetch(new URL(`/rest/v1/rpc/${name}`, apiUrl), {
    method: 'POST',
    headers: { ...authHeaders(account), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const responseBody = await response.text();
  assert.equal(response.ok, true, `${name} failed (${response.status}): ${responseBody}`);
  return response.status === 204 || !responseBody ? null : JSON.parse(responseBody);
}

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'rebanhosync-farm-invites-rls-'));
  for (const key of ['owner', 'manager', 'cowboy', 'outsider', 'ownerB']) await signUp(key);
  const roleRows = [
    ['owner', ids.farmA, accounts.owner.id, 'owner'],
    ['manager', ids.farmA, accounts.manager.id, 'manager'],
    ['cowboy', ids.farmA, accounts.cowboy.id, 'cowboy'],
    ['ownerB', ids.farmB, accounts.ownerB.id, 'owner'],
  ];
  const farms = `insert into public.fazendas(id,nome,created_by) values
    ('${ids.farmA}','Synthetic RLS farm A','${accounts.owner.id}'),
    ('${ids.farmB}','Synthetic RLS farm B','${accounts.ownerB.id}');`;
  const memberships = `insert into public.user_fazendas(user_id,fazenda_id,role,accepted_at) values
    ${roleRows.map(([, farmId, userId, role]) => `('${userId}','${farmId}','${role}',now())`).join(',\n')};`;
  const profileRows = ['owner', 'manager', 'cowboy', 'ownerB'].map((label) =>
    `('${accounts[label].id}','${label} synthetic contact','+5511999912345')`).join(',\n');
  const inviteRowsSql = [
    [ids.ownerInvite, ids.farmA, accounts.owner.id, 'owner', 'owner-pending@example.test'],
    [ids.managerInvite, ids.farmA, accounts.owner.id, 'manager', 'manager-pending@example.test'],
    [ids.cowboyInvite, ids.farmA, accounts.manager.id, 'cowboy', 'cowboy-pending@example.test'],
    [ids.farmBInvite, ids.farmB, accounts.ownerB.id, 'cowboy', 'farm-b-pending@example.test'],
  ].map(([id, farmId, issuer, role, email]) =>
    `('${id}','${farmId}','${issuer}','${email}','${role}','${randomUUID()}')`).join(',\n');
  db(`${farms}\n${memberships}\ninsert into public.user_profiles(user_id,display_name,phone) values ${profileRows};\ninsert into public.farm_invites(id,fazenda_id,invited_by,email,role,token) values ${inviteRowsSql};`);
});

after(async () => {
  try {
    if (Object.keys(accounts).length) {
      const userIds = Object.values(accounts).map(({ id }) => `'${id}'`).join(',');
      db(`delete from public.fazendas where id in ('${ids.farmA}','${ids.farmB}');\ndelete from auth.users where id in (${userIds});`);
    }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
});

test(`real Auth JWTs enforce farm_invites row access (${mode})`, async () => {
  const ownerRows = await inviteRows(accounts.owner, ids.farmA);
  assert.deepEqual(ownerRows.map((row) => row.role).sort(), ['cowboy', 'manager', 'owner']);
  assert.ok(ownerRows.every((row) => row.token));
  assert.equal((await inviteRows(accounts.owner, ids.farmB)).length, 0, 'owner must not cross farms');
  assert.deepEqual((await inviteRows(accounts.ownerB, ids.farmB)).map((row) => row.role), ['cowboy']);
  assert.equal((await inviteRows(accounts.ownerB, ids.farmA)).length, 0, 'other-farm owner must not read farm A');
  assert.equal((await inviteRows(accounts.cowboy, ids.farmA)).length, 0, 'cowboy has no direct invite access');
  assert.equal((await inviteRows(accounts.outsider, ids.farmA)).length, 0, 'outsider has no invite access');

  const managerRows = await inviteRows(accounts.manager, ids.farmA);
  if (mode === 'baseline') {
    assert.deepEqual(managerRows.map((row) => row.role).sort(), ['cowboy', 'manager', 'owner']);
    assert.ok(managerRows.some((row) => row.id === ids.ownerInvite && row.token));
    assert.ok(managerRows.some((row) => row.id === ids.managerInvite && row.token));
    console.log('BASELINE REPRODUCED: manager JWT directly selected owner/manager invite rows and tokens.');
  } else {
    assert.deepEqual(managerRows.map((row) => row.role), ['cowboy']);
    assert.equal(managerRows[0].id, ids.cowboyInvite);
    assert.equal(managerRows[0].token.length, 36, 'authorized cowboy invite token remains available to manager UI');
  }

  for (const label of ['owner', 'manager', 'cowboy']) {
    const visible = await profiles(accounts[label]);
    assert.deepEqual(visible.map((row) => row.user_id).sort(), [accounts.owner.id, accounts.manager.id, accounts.cowboy.id].sort(), `${label} must retain same-farm contacts`);
  }

  db(`update public.user_fazendas set deleted_at=now() where fazenda_id='${ids.farmA}' and user_id='${accounts.manager.id}';`);
  assert.equal((await inviteRows(accounts.manager, ids.farmA)).length, 0, 'revoked manager JWT must lose invite access');
  assert.deepEqual((await profiles(accounts.manager)).map((row) => row.user_id), [accounts.manager.id], 'revoked manager must lose colleagues contact access');
  db(`update public.user_fazendas set deleted_at=null where fazenda_id='${ids.farmA}' and user_id='${accounts.manager.id}';`);

  const preview = await rpc(accounts.outsider, 'get_invite_preview', { _token: ownerRows.find((row) => row.id === ids.cowboyInvite).token });
  assert.equal(preview.length, 1);
  assert.equal(preview[0].is_valid, true, 'preview remains callable without direct table SELECT');
  assert.equal(preview[0].fazenda_id, ids.farmA);

  const acceptToken = randomUUID();
  db(`insert into public.farm_invites(id,fazenda_id,invited_by,email,role,token) values ('${ids.acceptInvite}','${ids.farmA}','${accounts.owner.id}','${accounts.outsider.email}','cowboy','${acceptToken}');`);
  await rpc(accounts.outsider, 'accept_invite', { _token: acceptToken });
  const joined = new URL('/rest/v1/user_fazendas', apiUrl);
  joined.searchParams.set('select', 'user_id,fazenda_id,role,deleted_at');
  joined.searchParams.set('fazenda_id', `eq.${ids.farmA}`);
  const joinedResponse = await fetch(joined, { headers: authHeaders(accounts.outsider) });
  assert.equal(joinedResponse.ok, true);
  assert.ok((await joinedResponse.json()).some((row) =>
    row.user_id === accounts.outsider.id && row.fazenda_id === ids.farmA && row.role === 'cowboy' && row.deleted_at === null),
  'accept_invite must create the active cowboy membership for the authenticated recipient');
  assert.equal((await inviteRows(accounts.outsider, ids.farmA)).length, 0, 'accepted cowboy still has no direct invite access');
});
