// fallow-ignore-file unused-file -- Manual disposable integration entry; run with node --test.
// New, task-owned HTTP stack only. No existing container, network or credential is adopted.
// Run: node --test tests/codex/sanitario-v3-collaboration.http.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { finishV3Http, requireLocalImages } from './helpers/v3-http-cleanup.mjs';
import { beginV3Run, localContext, recoverV3Runs } from './helpers/v3-run-registry.mjs';
const label = 'rebanhosync.v3.http.run';
const run = randomUUID();
const prefix = `rebanhosync-v3-http-${run.slice(0,8)}`;
const cleanDockerEnv = env => { const copy = { ...env }; delete copy.DOCKER_HOST; delete copy.DOCKER_CONTEXT; return copy; };
const rawDocker = (args, options = {}) => execFileSync('docker', args, { encoding:'utf8', stdio:['pipe','pipe','pipe'], timeout:(args[0] === '--host' ? args[2] : args[0]) === 'exec' ? undefined : 30000, maxBuffer:8*1024*1024, ...options, env:cleanDockerEnv(options.env ?? process.env) }).trim();
const local = localContext(rawDocker);
let owner;
const currentRunOwner = () => owner;
const docker = (args, options = {}) => {
  const mutating = args[0] === 'create' || args[0] === 'start' || (args[0] === 'network' && args[1] === 'create');
  const dependent = mutating || args[0] === 'exec';
  if (owner && mutating) owner.uncertain(true);
  if (owner && dependent) owner.dependency(1);
  let result;
  try { result = rawDocker(['--host', local.endpoint, ...args], options); }
  catch (error) {
    if (owner && dependent && Number.isInteger(error.status) && !error.signal) owner.dependency(-1);
    throw error;
  }
  if (owner && dependent) owner.dependency(-1);
  if (owner && mutating) owner.uncertain(false);
  return result;
};
const images = {
  db: 'public.ecr.aws/supabase/postgres:17.6.1.167', rest: 'public.ecr.aws/supabase/postgrest:v16.2',
  auth: 'public.ecr.aws/supabase/gotrue:v2.196.0', edge: 'public.ecr.aws/supabase/edge-runtime:v1.74.3',
};
const secret = randomBytes(48).toString('hex');
const password = randomBytes(32).toString('hex');
const jwt = (claims) => {
  const head = Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url');
  const body = Buffer.from(JSON.stringify({iss:'supabase',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600,...claims})).toString('base64url');
  return `${head}.${body}.${createHmac('sha256',secret).update(`${head}.${body}`).digest('base64url')}`;
};
const anon = jwt({role:'anon'}), service = jwt({role:'service_role'});
const delay = ms => new Promise(r=>setTimeout(r,ms));
const db = `${prefix}-db`, auth = `${prefix}-auth`, rest = `${prefix}-rest`, edge = `${prefix}-edge`, gateway = `${prefix}-gateway`;
const sql = (input,user='postgres') => docker(['exec','-i',db,'psql','-XqAt','-U',user,'-d','postgres','-v','ON_ERROR_STOP=1'],{input});
const create = (name,image,env={},extra=[],command=[]) => {
  const id = docker(['create',...(process.env.J11_HTTP_ONLY === '1' ? [] : ['--rm']),'--pull=never','--restart=no','--name',name,'--network',prefix,'--label',`${label}=${run}`,
    ...Object.keys(env).flatMap(k=>['--env',k]),...extra,image,...command],{env:{...process.env,...env}});
  docker(['start',id]);
  return id;
};
const port = name => {
  const parsed = JSON.parse(docker(['inspect',name]))[0];
  assert.equal(parsed.Config.Labels[label],run);
  const bindings = Object.values(parsed.NetworkSettings.Ports).flat().filter(Boolean);
  assert.equal(bindings.length,1);
  assert.equal(bindings[0].HostIp,'127.0.0.1');
  return `http://127.0.0.1:${bindings[0].HostPort}`;
};
const ready = async (name,check) => {
  for(let i=0;i<120;i++) {
    const target={edge,auth,rest}[name];
    if(target && JSON.parse(docker(['inspect',target]))[0].State.Status==='exited') {
      const logs = process.env.J11_HTTP_ONLY === '1' ? spawnSync('docker',['--host',local.endpoint,'logs','--tail','25',target],{encoding:'utf8',env:cleanDockerEnv(process.env)}) : null;
      const diagnostic = `${logs?.stdout ?? ''}\n${logs?.stderr ?? ''}`.replaceAll(secret,'[redacted]').replaceAll(password,'[redacted]').replaceAll(service,'[redacted]').replaceAll(anon,'[redacted]');
      throw Error(`HTTP_FIXTURE_EXITED:${name} ${diagnostic}`);
    }
    try { if(await check()) return; } catch {} await delay(250);
  }
  throw Error(`HTTP_FIXTURE_NOT_READY:${name}`);
};
const runBaseline = (base, runOwner) => {
  sql(`alter role postgres password '${password}'`,'supabase_admin');
  runOwner.dependency(1);
  let finished = false;
  try {
    const output=execFileSync(process.execPath,['scripts/codex/validate-supabase-baseline-functional.mjs'],{
      encoding:'utf8',timeout:120000,env:{...process.env,
        DB_URL:port(db).replace('http://','postgresql://postgres@')+'/postgres',API_URL:base,FUNCTIONS_URL:base+'/functions/v1',
        PGPASSWORD:password,ANON_KEY:anon,SERVICE_ROLE_KEY:service,REBANHOSYNC_SKIP_FUNCTIONS_SERVE:'1',REBANHOSYNC_DISPOSABLE_LOCAL_DB:'1',
      },stdio:['ignore','pipe','pipe'],
    });
    finished = true; console.log(output);
  } catch(error) {
    finished = Number.isInteger(error.status) && !error.signal;
    const diagnostic=String(error.stdout??'')+'\n'+String(error.stderr??'');
    throw new Error(diagnostic.replaceAll(secret,'[redacted]').replaceAll(service,'[redacted]').replaceAll(anon,'[redacted]').replaceAll(password,'[redacted]'));
  } finally { if (finished) runOwner.dependency(-1); }
};

test('Agenda V3 through real Auth, Edge, RPC, PostgreSQL and authenticated pull',async t=>{
  const recovered = await recoverV3Runs(docker, local.fingerprint);
  if (recovered.length) console.log('V3 recovery:', JSON.stringify(recovered));
  owner = await beginV3Run(run, 'http', local.fingerprint);
  const dir = owner.record.directory;
  let base, failure, dirCreated = false, cleaned = false;
  try {
    mkdirSync(dir); dirCreated = true; writeFileSync(path.join(dir, '.v3-owner'), run, { flag:'wx' });
    requireLocalImages(docker, Object.values(images));
    docker(['network','create','--label',`${label}=${run}`,prefix]);
    create(db,images.db,{POSTGRES_HOST_AUTH_METHOD:'trust'},['--publish','127.0.0.1::5432'], process.env.J11_HTTP_ONLY === '1' ? ['postgres','-c','listen_addresses=*','-c','shared_preload_libraries=pg_cron','-c','cron.database_name=postgres','-c','cron.launch_active_jobs=off'] : []);
    await ready('postgres',()=>{docker(['exec',db,'pg_isready','-h','127.0.0.1','-U','postgres']);return true;});
    if (process.env.J11_HTTP_ONLY === '1') sql('alter role postgres superuser;','supabase_admin');
    for(const f of readdirSync('supabase/migrations').filter(x=>x.endsWith('.sql')).sort()) sql(readFileSync(`supabase/migrations/${f}`,'utf8'));
    sql(`alter role postgres password '${password}'; alter role authenticator password '${password}'; alter role supabase_auth_admin password '${password}';`,'supabase_admin');
    const gatewayCode = `Deno.serve({port:9000},async req=>{ const u=new URL(req.url); const match=u.pathname.startsWith('/auth/v1')?['/auth/v1','${auth}:9999']:u.pathname.startsWith('/rest/v1')?['/rest/v1','${rest}:3000']:['/functions/v1','${edge}:9000']; const target='http://'+match[1]+u.pathname.slice(match[0].length)+u.search; try {return await fetch(new Request(target,req));} catch {return new Response('Fixture dependency unavailable',{status:502});} });`;
    writeFileSync(path.join(dir,'index.ts'),gatewayCode);
    create(rest,images.rest,{
      PGRST_DB_URI:`postgres://authenticator:${password}@${db}:5432/postgres`,PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret,PGRST_DB_EXTRA_SEARCH_PATH:'public,extensions',
    });
    create(auth,images.auth,{
      GOTRUE_API_HOST:'0.0.0.0',GOTRUE_API_PORT:'9999',API_EXTERNAL_URL:`http://${gateway}:9000/auth/v1`,
      GOTRUE_DB_DRIVER:'postgres',GOTRUE_DB_DATABASE_URL:`postgres://supabase_auth_admin:${password}@${db}:5432/postgres`,
      GOTRUE_SITE_URL:'http://localhost',GOTRUE_JWT_SECRET:secret,GOTRUE_JWT_EXP:'3600',GOTRUE_JWT_AUD:'authenticated',GOTRUE_JWT_DEFAULT_GROUP_NAME:'authenticated',GOTRUE_JWT_ADMIN_ROLES:'service_role',
      GOTRUE_EXTERNAL_EMAIL_ENABLED:'true',GOTRUE_MAILER_AUTOCONFIRM:'true',GOTRUE_RATE_LIMIT_EMAIL_SENT:'100',
    });
    create(gateway,images.edge,{},['--publish','127.0.0.1::9000','--mount',`type=bind,src=${dir},dst=/main,readonly`],['start','--main-service','/main']);
    create(edge,images.edge,{
      SUPABASE_URL:`http://${gateway}:9000`,SUPABASE_ANON_KEY:anon,SUPABASE_SERVICE_ROLE_KEY:service,
    },['--mount',`type=bind,src=${path.resolve('supabase/functions')},dst=/repo/supabase/functions,readonly`,'--mount',`type=bind,src=${path.resolve('src')},dst=/repo/src,readonly`],['start','--main-service','/repo/supabase/functions/sync-batch']);
    base=port(gateway);
    const api=async(route,token,method='GET',body)=>{
      const response=await fetch(base+route,{method,headers:{apikey:anon,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
      const text=await response.text();
      let data; try {data=JSON.parse(text);} catch {data={error:'NON_JSON_RESPONSE'};}
      return {status:response.status,data};
    };
    await ready('auth',async()=> (await api('/auth/v1/health')).status===200);
    await ready('rest',async()=> (await api('/rest/v1/',anon)).status===200);
    await ready('edge',async()=> (await api('/functions/v1/sync-batch')).status===401);
    const users=[];
    for(const role of ['owner','manager','cowboy','outsider']) {
      const credentials={email:`${role}-${run}@example.test`,password:randomBytes(24).toString('hex')};
      const r=await api('/auth/v1/signup',null,'POST',credentials);
      assert.equal(r.status,200,`Auth signup ${role}: ${r.data.error_code??'unexpected response'}`);
      assert(r.data.user?.id && r.data.access_token,'AUTH_CONFIRMED_SESSION_REQUIRED');
      const signed=await api('/auth/v1/token?grant_type=password',null,'POST',credentials);
      assert.equal(signed.status,200); assert(signed.data.access_token);
      users.push({role,id:r.data.user.id,token:signed.data.access_token});
    }
    const runOwner=currentRunOwner();
    const [owner,manager,cowboy,outsider]=users;
    const farm=randomUUID(),other=randomUUID(),animals=Array.from({length:30},randomUUID),foreign=randomUUID(),agenda=randomUUID();
    sql(`insert into public.fazendas(id,nome) values('${farm}','HTTP V3 fixture'),('${other}','HTTP other');
      insert into public.user_fazendas(user_id,fazenda_id,role) values ${users.map(u=>`('${u.id}','${u===outsider?other:farm}','${u===outsider?'owner':u.role}')`).join(',')};
      insert into public.animais(id,fazenda_id,identificacao,sexo) values ${animals.map(id=>`('${id}','${farm}','${id}','F')`).join(',')},('${foreign}','${other}','foreign','F');
      insert into public.sanitario_sync_v2_gates(fazenda_id,enabled,minimum_contract_version,maximum_contract_version,foundation_state) values('${farm}',true,3,3,'ready');`);
    if (process.env.J11_HTTP_ONLY === '1') {
      await t.test('J13 Auth, Edge, atomic calf command and authenticated snapshot', async () => {
        const calf=animals[3], task=randomUUID(), event=randomUUID(), tx=randomUUID(), opId=randomUUID(), detailOp=randomUUID();
        sql(`insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload) values('${task}','${farm}','pesagem','pesagem_d7','2026-05-08','${calf}','{"journey":"cria","milestone_key":"pesagem_d7"}');`);
        const meta={fazenda_id:farm,client_id:'j13-http-device',client_tx_id:tx,client_recorded_at:'2026-12-01T12:00:00Z'};
        const op={domain:'calf_journey_v1',command:'apply_calf_journey',contract_version:1,fazenda_id:farm,client_tx_id:tx,client_op_id:opId,agenda_id:task,
          event:{...meta,id:event,dominio:'pesagem',animal_id:calf,source_task_id:task,client_op_id:opId,occurred_at:'2026-05-08T15:00:00Z',
            payload:{journey:'cria',milestone_key:'pesagem_d7',occurrence_precision:'day',occurrence_date:'2026-05-08'}},
          detail:{...meta,evento_id:event,client_op_id:detailOp,peso_kg:38,payload:{}}};
        const envelope={client_id:'j13-http-device',fazenda_id:farm,client_tx_id:tx,ops:[op]};
        const first=await api('/functions/v1/sync-batch',owner.token,'POST',envelope);
        assert.equal(first.status,200); assert.equal(first.data.results?.[0]?.status,'APPLIED',JSON.stringify(first.data));
        const replay=await api('/functions/v1/sync-batch',owner.token,'POST',envelope);
        assert.equal(replay.data.results?.[0]?.canonical_result?.replayed,true,JSON.stringify(replay.data));
        const snapshot=await api('/rest/v1/rpc/calf_journey_snapshot_v1',owner.token,'POST',{p_farm:farm,p_event:event,p_animal:calf,p_agenda:task});
        assert.equal(snapshot.status,200); assert.equal(snapshot.data.event?.id,event); assert.equal(snapshot.data.weight?.peso_kg,38);
        assert.equal(snapshot.data.agenda?.source_evento_id,event);
        assert.equal((await api('/functions/v1/sync-batch',outsider.token,'POST',envelope)).status,403);
      });
      await t.test('J11 Auth, Edge, atomic RPC, replay and authenticated reconciliation', async () => {
        const bull=randomUUID(), event=randomUUID();
        sql(`insert into public.animais(id,fazenda_id,identificacao,sexo,status,habilitado_monta) values('${bull}','${farm}','J11 bull','M','ativo',true);`);
        const tx=randomUUID(), opId=randomUUID();
        const op={domain:'reproduction_v1',command:'apply_reproduction',contract_version:1,fazenda_id:farm,client_tx_id:tx,client_op_id:opId,
          event:{id:event,animal_id:animals[0],occurred_at:'2026-02-01T15:00:00.000Z',payload:{occurrence_precision:'day',occurrence_date:'2026-02-01'}},
          detail:{tipo:'IA',macho_id:bull,payload:{schema_version:1}}};
        const envelope={client_id:'j11-http-device',fazenda_id:farm,client_tx_id:tx,ops:[op]};
        const first=await api('/functions/v1/sync-batch',owner.token,'POST',envelope);
        assert.equal(first.status,200); assert.equal(first.data.results?.[0]?.status,'APPLIED',JSON.stringify(first.data));
        const replay=await api('/functions/v1/sync-batch',owner.token,'POST',envelope);
        assert.equal(replay.status,200); assert.equal(replay.data.results?.[0]?.status,'APPLIED',JSON.stringify(replay.data));
        assert.equal(replay.data.results[0].canonical_result.replayed,true);
        assert.equal(sql(`select count(*) from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id where e.id='${event}'`),'1');
        const snapshot=await api('/rest/v1/rpc/reproduction_reconciliation_snapshot_v1',owner.token,'POST',{p_farm:farm,p_event:event,p_animal:animals[0]});
        assert.equal(snapshot.status,200); assert.equal(snapshot.data.evento?.id,event); assert.equal(snapshot.data.detalhe?.evento_id,event);
        const invalidTx=randomUUID(), invalid={...op,client_tx_id:invalidTx,client_op_id:randomUUID(),event:{...op.event,id:randomUUID()},detail:{...op.detail,macho_id:'invalid-uuid'}};
        const invalidResult=await api('/functions/v1/sync-batch',owner.token,'POST',{...envelope,client_tx_id:invalidTx,ops:[invalid]});
        assert.equal(invalidResult.status,200); assert.equal(invalidResult.data.results?.[0]?.status,'REJECTED',JSON.stringify(invalidResult.data));
        assert.equal(invalidResult.data.results[0].reason_code,'REPRODUCTION_INPUT_INVALID');
        const excluded=await api('/functions/v1/sync-batch',outsider.token,'POST',envelope);
        assert.equal(excluded.status,403);
      });
      await t.test('a projeção do parto não sobrepõe manejo reprodutivo posterior', async () => {
        const bull = randomUUID(), cow = animals[1], birth = randomUUID(), birthTx = randomUUID();
        sql(`insert into public.animais(id,fazenda_id,identificacao,sexo,status,habilitado_monta) values('${bull}','${farm}','J12 race bull','M','ativo',true);`);
        const send = async (tx, op) => api('/functions/v1/sync-batch',owner.token,'POST',{ client_id:'j12-http-device', fazenda_id:farm, client_tx_id:tx, ops:[op] });
        const command = (tx,id,date,detail) => ({ domain:'reproduction_v1', command:'apply_reproduction', contract_version:1, fazenda_id:farm, client_tx_id:tx, client_op_id:randomUUID(),
          event:{id,animal_id:cow,occurred_at:`${date}T15:00:00.000Z`,payload:{occurrence_precision:'day',occurrence_date:date}}, detail });
        const serviceId=randomUUID(), serviceTx=randomUUID();
        assert.equal((await send(serviceTx,command(serviceTx,serviceId,'2025-07-22',{tipo:'IA',macho_id:bull,payload:{schema_version:1}}))).data.results?.[0]?.status,'APPLIED');
        const birthOp=command(birthTx,birth,'2026-05-01',{tipo:'parto',payload:{schema_version:1,episode_evento_id:serviceId,data_parto_real:'2026-05-01',numero_crias:1,resultados_crias:['natimorto']}});
        birthOp.calves=[];
        assert.equal((await send(birthTx,birthOp)).data.results?.[0]?.status,'APPLIED');
        const revision=Number(sql(`select revision from public.animais where id='${cow}'`));
        const laterTx=randomUUID();
        assert.equal((await send(laterTx,command(laterTx,randomUUID(),'2026-06-20',{tipo:'IA',macho_id:bull,payload:{schema_version:1}}))).data.results?.[0]?.status,'APPLIED');
        const projectionId=randomUUID();
        const result=await send(birthTx,{client_op_id:projectionId,table:'animais',action:'UPDATE',expected_revision:revision,
          record:{id:cow,fazenda_id:farm,client_tx_id:birthTx,client_op_id:projectionId,client_id:'j12-http-device',client_recorded_at:new Date().toISOString(),payload:{taxonomy_facts:{schema_version:1,prenhez_confirmada:false,data_ultimo_parto:'2026-05-01'}}}});
        assert.equal(result.status,200);
        assert.equal(result.data.results?.[0]?.status,'CONFLICT',JSON.stringify(result.data));
        assert.equal(result.data.results?.[0]?.reason_code,'REPRODUCTION_PROJECTION_STALE');
        const history=await api(`/rest/v1/eventos?select=id&fazenda_id=eq.${farm}&animal_id=eq.${cow}&dominio=eq.reproducao&deleted_at=is.null&order=id.asc`,owner.token);
        assert.equal(history.status,200);
        const retry=await send(birthTx,{client_op_id:projectionId,table:'animais',action:'UPDATE',expected_revision:revision,
          record:{id:cow,fazenda_id:farm,client_tx_id:birthTx,client_op_id:projectionId,client_id:'j12-http-device',client_recorded_at:new Date().toISOString(),payload:{taxonomy_facts:{schema_version:1,data_ultimo_parto:'2026-05-01'},__reproduction_history_ids:history.data.map(row=>row.id)}}});
        assert.equal(retry.data.results?.[0]?.status,'APPLIED',JSON.stringify(retry.data));
        assert.equal(sql(`select payload ? '__reproduction_history_ids' from public.animais where id='${cow}'`),'f');
      });
      await t.test('J11/J13 Dexie queues through real HTTP and reconciliation', () => {
        runOwner.dependency(1);
        let finished = false;
        try {
          const output=execFileSync(process.execPath,['node_modules/vitest/vitest.mjs','run','tests/codex/j11-reproduction-http.integration.test.ts','tests/codex/j13-calf-http.integration.test.ts','--pool=threads','--maxWorkers=1'],{
            encoding:'utf8',timeout:180000,stdio:['ignore','pipe','pipe'],env:{...process.env,
              VITE_SUPABASE_URL:base,VITE_SUPABASE_PUBLISHABLE_KEY:anon,VITE_SUPABASE_FUNCTIONS_URL:base+'/functions/v1',
              J11_TEST_DB_URL:`postgresql://postgres:${password}@127.0.0.1:${new URL(port(db)).port}/postgres`,J11_TEST_DISPOSABLE:'1',
            },
          });
          finished = true; console.log(output);
        } catch(error) {
          finished = Number.isInteger(error.status) && !error.signal;
          const diagnostic=String(error.stdout??'')+'\n'+String(error.stderr??'');
          throw new Error(diagnostic.replaceAll(secret,'[redacted]').replaceAll(service,'[redacted]').replaceAll(anon,'[redacted]').replaceAll(password,'[redacted]'));
        } finally { if (finished) runOwner.dependency(-1); }
      });
      if (process.env.A05_B04_BASELINE === '1') await t.test('baseline funcional no mesmo stack novo e descartável', () => runBaseline(base,runOwner));
      return;
    }
    await t.test('animal identifiers and ancestry enforce farm integrity', () => {
      const a=randomUUID(), b=randomUUID();
      assert.equal(sql("select public.animal_identifier_key(U&'  \\00C1\\00A0B  ');"), 'ab');
      assert.throws(() => sql(`begin; insert into public.animais(id,fazenda_id,identificacao,sexo) values ('${a}','${farm}','Á B','M'),('${b}','${farm}','ab','M'); rollback;`), /duplicate key/);
      assert.throws(() => sql(`begin; insert into public.animais(id,fazenda_id,identificacao,sexo,pai_id) values ('${a}','${farm}','self-${a}','M','${a}'); rollback;`), /ANIMAL_GENEALOGY_CYCLE/);
      assert.throws(() => sql(`begin; insert into public.animais(id,fazenda_id,identificacao,sexo,pai_id) values ('${a}','${farm}','cross-${a}','M','${foreign}'); rollback;`), /foreign key/);
      assert.throws(() => sql(`begin; insert into public.animais(id,fazenda_id,identificacao,sexo,pai_id) values ('${a}','${farm}','missing-${a}','M','${randomUUID()}'); rollback;`), /foreign key/);
      assert.throws(() => sql(`begin; insert into public.animais(id,fazenda_id,identificacao,sexo) values ('${a}','${farm}','ga-${a}','M'),('${b}','${farm}','gb-${b}','M'); update public.animais set pai_id='${b}' where id='${a}'; update public.animais set pai_id='${a}' where id='${b}'; rollback;`), /ANIMAL_GENEALOGY_CYCLE/);
    });
    await t.test('concurrent genealogy changes cannot form a cycle', async () => {
      const a=randomUUID(), b=randomUUID();
      sql(`insert into public.animais(id,fazenda_id,identificacao,sexo) values ('${a}','${farm}','con-a-${a}','M'),('${b}','${farm}','con-b-${b}','M');`);
      const pgPort = Number(new URL(port(db)).port);
      const first = new pg.Client({host:'127.0.0.1',port:pgPort,user:'postgres',password,database:'postgres'});
      const second = new pg.Client({host:'127.0.0.1',port:pgPort,user:'postgres',password,database:'postgres'});
      await Promise.all([first.connect(),second.connect()]);
      try {
        await first.query('begin'); await second.query('begin');
        await first.query('update public.animais set pai_id=$1 where id=$2',[b,a]);
        const competing = second.query('update public.animais set pai_id=$1 where id=$2',[a,b]);
        await new Promise(resolve => setTimeout(resolve, 100));
        await first.query('commit');
        await assert.rejects(competing, /ANIMAL_GENEALOGY_CYCLE/);
        await second.query('rollback');
        const result = await first.query('select pai_id from public.animais where id=$1',[b]);
        assert.equal(result.rows[0].pai_id,null);
      } finally { await Promise.allSettled([first.end(),second.end()]); }
    });
    await t.test('concurrent normalized identities conflict only inside a farm', async () => {
      const a=randomUUID(), b=randomUUID(), c=randomUUID(), tag=`TEST-${randomUUID()}`;
      const pgPort = Number(new URL(port(db)).port);
      const first = new pg.Client({host:'127.0.0.1',port:pgPort,user:'postgres',password,database:'postgres'});
      const second = new pg.Client({host:'127.0.0.1',port:pgPort,user:'postgres',password,database:'postgres'});
      await Promise.all([first.connect(),second.connect()]);
      try {
        await first.query('begin'); await second.query('begin');
        await first.query("insert into public.animais(id,fazenda_id,identificacao,sexo) values ($1,$2,$3,'M')",[a,farm,`Á ${tag}`]);
        const competing=second.query("insert into public.animais(id,fazenda_id,identificacao,sexo) values ($1,$2,$3,'M')",[b,farm,`a${tag.toLowerCase()}`]);
        await new Promise(resolve => setTimeout(resolve,100));
        await first.query('commit');
        await assert.rejects(competing, error => error.code === '23505');
        await second.query('rollback');
        await first.query("insert into public.animais(id,fazenda_id,identificacao,sexo) values ($1,$2,$3,'M')",[c,other,`a${tag.toLowerCase()}`]);
      } finally { await Promise.allSettled([first.end(),second.end()]); }
    });
    const op=(command,payload)=>({domain:'sanitario_v2',command,contract_version:3,client_op_id:randomUUID(),client_tx_id:randomUUID(),domain_op_id:randomUUID(),payload});
    const manage=(action,extra={})=>op('manage_agenda',{agenda_id:agenda,action,...extra});
    const envelope=(operation,f=farm)=>({client_id:'http-fixture-device',fazenda_id:f,client_tx_id:operation.client_tx_id,ops:[operation]});
    const send=async(operation,user=owner)=>{
      const r=await api('/functions/v1/sync-batch',user.token,'POST',envelope(operation));
      assert.equal(r.status,200,`Edge response ${r.status}`);
      assert.equal(r.data.results?.length,1);
      return r.data.results[0];
    };
    const applied=async(operation,user=owner)=>{
      const r=await send(operation,user); assert.equal(r.status,'APPLIED',r.reason_code); return r.canonical_result;
    };
    const pull=async(table,filter='',user=owner)=>{
      const r=await api(`/rest/v1/${table}?select=*&${filter}`,user.token); assert.equal(r.status,200); assert(Array.isArray(r.data));return r.data;
    };
    await t.test('UPDATE de lote sem linha não recebe confirmação falsa',async()=>{
      const lot=randomUUID();
      sql(`insert into public.lotes(id,fazenda_id,nome) values('${lot}','${farm}','Original')`);
      const update=(id,nome)=>({table:'lotes',action:'UPDATE',client_op_id:randomUUID(),client_tx_id:randomUUID(),record:{id,nome}});
      const denied=await send(update(lot,'Cowboy'),cowboy);
      assert.equal(denied.status,'REJECTED'); assert.equal(denied.reason_code,'LOT_UPDATE_NOT_APPLIED');
      assert.equal(sql(`select nome from public.lotes where id='${lot}'`),'Original');
      assert.equal((await send(update(lot,'Owner'))).status,'APPLIED');
      assert.equal(sql(`select nome from public.lotes where id='${lot}'`),'Owner');
      assert.equal((await send(update(randomUUID(),'Missing'))).reason_code,'LOT_UPDATE_NOT_APPLIED');
    });
    await t.test('Lote-pasto especializado mantém papel, transação e replay HTTP',async()=>{
      const lot=randomUUID(), pasture=randomUUID(), event=randomUUID(), tx=randomUUID(), opId=randomUUID();
      sql(`insert into public.lotes(id,fazenda_id,nome) values('${lot}','${farm}','HTTP pasture lot'); insert into public.pastos(id,fazenda_id,nome) values('${pasture}','${farm}','HTTP pasture');`);
      const command={domain:'movement_lot_pasture_v1',command:'apply_lot_pasture',contract_version:1,fazenda_id:farm,client_tx_id:tx,client_op_id:opId,event_id:event,lote_id:lot,from_pasto_id:null,to_pasto_id:pasture,expected_version:'0',occurred_at:'2026-10-01T12:00:00Z'};
      assert.equal((await send(command,cowboy)).status,'REJECTED');
      const first=await send(command,owner); assert.equal(first.status,'APPLIED');
      const replay=await send(command,owner); assert.equal(replay.status,'APPLIED'); assert.equal(replay.canonical_result.replayed,true);
      assert.equal(sql(`select count(*) from public.eventos_movimentacao where evento_id='${event}'`),'1');
      assert.equal(sql(`select pasto_id from public.lotes where id='${lot}'`),pasture);
      assert.equal(sql(`select count(*) from public.pasto_ocupacoes where lote_id='${lot}' and status='aberta'`),'1');
    });
    await t.test('fronteira HTTP bloqueia escrita genérica e mantém snapshot isolado',async()=>{
      const lot=randomUUID(), pasture=randomUUID(), event=randomUUID();
      sql(`insert into public.lotes(id,fazenda_id,nome) values('${lot}','${farm}','HTTP cutover lot'); insert into public.pastos(id,fazenda_id,nome) values('${pasture}','${farm}','HTTP cutover pasture');`);
      const fact={table:'eventos',action:'INSERT',client_op_id:randomUUID(),client_tx_id:randomUUID(),record:{id:event,dominio:'movimentacao',occurred_at:'2026-10-01T12:00:00Z',lote_id:lot}};
      assert.notEqual((await send(fact,owner)).status,'APPLIED');
      const update={table:'lotes',action:'UPDATE',client_op_id:randomUUID(),client_tx_id:randomUUID(),record:{id:lot,pasto_id:pasture}};
      assert.notEqual((await send(update,owner)).status,'APPLIED');
      const direct=await api('/rest/v1/pasto_ocupacoes',owner.token,'POST',{fazenda_id:farm,lote_id:lot,pasto_id:pasture,entrada_em:'2026-10-01T12:00:00Z'});
      assert.notEqual(direct.status,201);
      assert.equal(sql(`select count(*) from public.eventos where id='${event}'`),'0');
      assert.equal(sql(`select count(*) from public.pasto_ocupacoes where lote_id='${lot}'`),'0');
      const snapshot=await api('/rest/v1/rpc/lot_pasture_current_snapshot_v1',owner.token,'POST',{p_farm:farm});
      assert.equal(snapshot.status,200); assert.equal(snapshot.data.fazenda_id,farm);
      assert.equal(snapshot.data.lotes.find(row=>row.id===lot).pasto_id,null);
      const denied=await api('/rest/v1/rpc/lot_pasture_current_snapshot_v1',outsider.token,'POST',{p_farm:farm});
      assert.equal(denied.status,200); assert.equal(denied.data,null);
    });
    await t.test('conflito temporal é factual e não causa retry técnico infinito',async()=>{
      const lot=randomUUID(), origin=randomUUID(), destination=randomUUID(), event=randomUUID(), tx=randomUUID(), opId=randomUUID();
      sql(`insert into public.pastos(id,fazenda_id,nome) values('${origin}','${farm}','Origin'),('${destination}','${farm}','Destination'); insert into public.lotes(id,fazenda_id,nome,pasto_id) values('${lot}','${farm}','Temporal lot','${origin}'); insert into public.pasto_ocupacoes(fazenda_id,lote_id,pasto_id,entrada_em) values('${farm}','${lot}','${origin}','2026-10-02T12:00:00Z');`);
      const command={domain:'movement_lot_pasture_v1',command:'apply_lot_pasture',contract_version:1,fazenda_id:farm,client_tx_id:tx,client_op_id:opId,event_id:event,lote_id:lot,from_pasto_id:origin,to_pasto_id:destination,expected_version:'0',occurred_at:'2026-10-01T12:00:00Z'};
      const response=await send(command,owner);
      assert.equal(response.status,'CONFLICT'); assert.equal(response.canonical_result.status,'PROJECTION_CONFLICT'); assert.equal(response.reason_code,'LOT_PASTURE_OCCUPANCY_TIME_CONFLICT');
      assert.equal(sql(`select pasto_id from public.lotes where id='${lot}'`),origin);
      assert.equal(sql(`select count(*) from public.eventos where id='${event}'`),'1');
    });
    if(process.env.J10_LOT_PASTURE_INTEGRATION==='1') await t.test('writer offline reconcilia pela Edge e snapshot reais',()=>{
      const lot=randomUUID(), pasture=randomUUID();
      sql(`insert into public.lotes(id,fazenda_id,nome) values('${lot}','${farm}','J10 writer lot'); insert into public.pastos(id,fazenda_id,nome) values('${pasture}','${farm}','J10 writer pasture');`);
      runOwner.dependency(1); let finished=false;
      try {
        for (const testFile of ['src/lib/offline/__tests__/lotPastureReal.integration.test.ts','src/lib/offline/__tests__/lotPastureRealReader.integration.test.ts']) execFileSync(process.execPath,['node_modules/vitest/vitest.mjs','run','--maxWorkers=1',testFile],{
          encoding:'utf8',timeout:120000,stdio:['ignore','pipe','pipe'],env:{...process.env,
            J10_DISPOSABLE:'1',J10_TEST_API:base,J10_TEST_ANON:anon,J10_TEST_TOKEN:owner.token,J10_TEST_USER:owner.id,J10_TEST_FARM:farm,J10_TEST_LOT:lot,J10_TEST_PASTURE:pasture,
            VITE_SUPABASE_URL:base,VITE_SUPABASE_FUNCTIONS_URL:base+'/functions/v1',VITE_SUPABASE_PUBLISHABLE_KEY:anon,
          },
        });
        finished=true;
      } catch(error) {
        finished=Number.isInteger(error.status) && !error.signal;
        throw new Error(`J10_WRITER_HTTP_FAILED: ${error.stdout?.toString().slice(-3000) ?? ''} ${error.stderr?.toString().slice(-3000) ?? ''}`);
      } finally { if(finished) runOwner.dependency(-1); }
    });
    await t.test('óbito: lote factual, cancelamento condicional, dispensa coletiva, ACK perdido e isolamento HTTP',async()=>{
      const a=randomUUID(), ordinary=randomUUID(), death=randomUUID(), tx=randomUUID();
      await applied(op('create_agenda',{agenda:{id:a,dedup_key:a,janela_inicio:'2026-11-04',data_programada:'2026-11-04',acao_sanitaria:'vacinacao',client_recorded_at:'2026-11-04T12:00:00Z'},animal_ids:animals.slice(0,2)}));
      sql(`insert into public.agenda_itens(id,fazenda_id,animal_id,dominio,tipo,status,data_prevista) values('${ordinary}','${farm}','${animals[0]}','ecc','ecc','agendado',current_date)`);
      const fact={table:'eventos',action:'INSERT',client_op_id:randomUUID(),record:{id:death,fazenda_id:farm,animal_id:animals[0],dominio:'obito',occurred_at:'2026-11-04T12:00:00Z'}};
      const cancel={domain:'obito_agenda_v1',client_op_id:randomUUID(),agenda_id:ordinary,animal_id:animals[0],death_event_id:death,fazenda_id:farm};
      const dispense={...op('death_participant',{agenda_id:a,animal_id:animals[0],death_event_id:death}),client_tx_id:tx};
      const body={client_id:'http-fixture-device',fazenda_id:farm,client_tx_id:tx,ops:[fact,cancel,dispense]};
      const result=await api('/functions/v1/sync-batch',owner.token,'POST',body);
      assert.equal(result.status,200); assert.equal(result.data.results.length,3);
      assert(result.data.results.every(r=>r.status==='APPLIED'),JSON.stringify(result.data.results.map(r=>({status:r.status,reason:r.reason_code}))));
      const replay=await api('/functions/v1/sync-batch',owner.token,'POST',body);
      assert.equal(replay.status,200); assert(replay.data.results.every(r=>r.status==='APPLIED'));
      assert.equal((await pull('agenda_itens',`id=eq.${ordinary}`))[0].status,'cancelado');
      const participants=await pull('sanitario_agenda_animais_v2',`agenda_id=eq.${a}`);
      assert.equal(participants.find(p=>p.animal_id===animals[0]).not_executed_reason,`obito:${death}`);
      assert.equal(participants.find(p=>p.animal_id===animals[1]).planned_status,'planejado');
      assert.equal((await pull('sanitario_agenda_v2',`id=eq.${a}`))[0].status,'programada');
      assert.equal((await api('/functions/v1/sync-batch',jwt({sub:owner.id,role:'authenticated',aud:'authenticated',exp:1}),'POST',body)).status,401);
      assert.equal((await api('/functions/v1/sync-batch',owner.token,'POST',{...body,fazenda_id:other})).status,403);
      assert.equal((await api('/functions/v1/sync-batch',outsider.token,'POST',body)).status,403);
      assert.equal((await api('/rest/v1/obito_agenda_receipts',owner.token)).status,403);
      const directCancel=await api('/rest/v1/rpc/internal_obito_agenda_cancel',owner.token,'POST',{
        actor_user_id:owner.id,fazenda_id:farm,agenda_id:ordinary,animal_id:animals[0],death_event_id:death,
        client_op_id:cancel.client_op_id,client_tx_id:tx,client_id:'http-fixture-device',
      });
      assert.equal(directCancel.status,403);
      const directSanitary=await api('/rest/v1/rpc/internal_sanitario_admit_v3',owner.token,'POST',{
        actor_user_id:owner.id,fazenda_id:farm,command:'death_participant',operation_args:{},receipt_only:false,
      });
      assert.equal(directSanitary.status,403);
    });
    await t.test('real Auth tokens, expired JWT and farm-switch are enforced',async()=>{
      const operation=manage('prepare_close');
      for(const token of [null,'invalid',jwt({sub:owner.id,role:'authenticated',aud:'authenticated',exp:1})])
        assert.equal((await api('/functions/v1/sync-batch',token,'POST',envelope(operation))).status,401);
      assert.equal((await api('/functions/v1/sync-batch',outsider.token,'POST',envelope(operation))).status,403);
      assert.equal((await api('/functions/v1/sync-batch',owner.token,'POST',envelope(operation,other))).status,403);
    });
    await applied(op('create_agenda',{agenda:{id:agenda,dedup_key:agenda,janela_inicio:'2026-10-30',data_programada:'2026-10-30',acao_sanitaria:'vacinacao',client_recorded_at:'2026-10-30T12:00:00Z'},animal_ids:animals}));
    const p1=randomUUID(),p2=randomUUID();
    await t.test('Owner and Cowboy participation; Cowboy manager actions and direct RPC denied',async()=>{
      await applied(manage('participate',{participation_id:p1}));
      await applied(manage('participate',{participation_id:p2}),cowboy);
      for(const action of ['prepare_close','confirm_close','resolve','decide_continuation'])
        assert.equal((await send(manage(action),cowboy)).status,'REJECTED');
      for(const user of [owner,manager,cowboy,outsider]) {
        const r=await api('/rest/v1/rpc/internal_sanitario_admit_v3',user.token,'POST',{actor_user_id:user.id,fazenda_id:farm,command:'manage_agenda',operation_args:{},receipt_only:false});
        assert([401,403].includes(r.status),'DIRECT_AUTHENTICATED_RPC_DENIED');
      }
    });
    const group=(ids,participant,sequence)=>({...op('apply_factual_core',{
      event:{id:randomUUID(),natureza:'primary_execution',source_sanitario_agenda_v2_id:agenda,occurred_at:'2026-10-30T12:00:00Z',client_recorded_at:'2026-10-30T12:00:00Z',payload:{sanitario_v3_progressive:true,participation_id:participant,participation_sequence:sequence}},
      detail:{tipo:'vacinacao',produto_nome_snapshot:'Produto HTTP',dose_quantidade:2,dose_unidade:'mL',via_aplicacao:'SC'},event_animals:ids.map(animal_id=>({id:randomUUID(),animal_id})),
    }),expected_revision:0});
    const first=group(animals.slice(0,15),p1,1);
    await t.test('simultaneous operators, ACK replay, three Events and 25 attendance rows',async()=>{
      await Promise.all([applied(first),applied(group(animals.slice(15,20),p2,1),cowboy)]);
      await applied(group(animals.slice(20,25),p2,2),cowboy);
      const replay=await applied(first);
      assert.equal(replay.evento_id,first.payload.event.id);
      assert.equal((await pull('sanitario_atendimentos',`fazenda_id=eq.${farm}`)).length,25);
      assert.equal((await pull('eventos',`source_sanitario_agenda_v2_id=eq.${agenda}`)).length,3);
      const rejected=await send(group([foreign],p2,3),cowboy); assert.notEqual(rejected.status,'APPLIED');
    });
    const reasons=animals.slice(25).map(animal_id=>({animal_id,reason:'Não localizado'}));
    let closed;
    await t.test('Manager resolves collision; missing participant sequence and duplicate not_executed block closure',async()=>{
      assert.equal((await send(manage('prepare_close'),manager)).reason_code,'SANITARIO_PARTICIPANTS_INCOMPLETE');
      await applied(manage('complete',{participation_id:p1,final_sequence:1}));
      await applied(manage('complete',{participation_id:p2,final_sequence:3}),cowboy);
      assert.equal((await send(manage('prepare_close'),manager)).reason_code,'SANITARIO_PARTICIPANTS_INCOMPLETE');
      const collision=group([animals[0]],p2,3);
      assert.equal((await send(collision,cowboy)).status,'CONFLICT');
      assert.equal((await send(manage('prepare_close'),manager)).reason_code,'SANITARIO_UNRESOLVED_EVIDENCE');
      await applied(manage('resolve',{declaration_id:collision.client_op_id,decision:'duplicate',reason:'Mesma aplicação'}),manager);
      assert.equal((await send(manage('prepare_close',{not_executed:[...reasons,reasons[0]]}),manager)).reason_code,'SANITARIO_NOT_EXECUTED_TARGET_INVALID');
    });
    await t.test('Manager closes partial result; replay and pull retain date, snapshot and individual facts',async()=>{
      const barrier=await applied(manage('prepare_close',{not_executed:reasons}),manager);
      const close=manage('confirm_close',{barrier_id:barrier.barrier_id});
      closed=await applied(close,manager);
      assert.deepEqual(await applied(close,manager),closed);
      assert.equal(closed.snapshot.outcome,'partial');
      assert.equal(closed.snapshot.animals.filter(a=>a.planned_status==='nao_executado').length,5);
      assert.equal(closed.snapshot.agenda.data_programada,'2026-10-30');
      assert.equal((await pull('sanitario_agenda_v2',`id=eq.${agenda}`))[0].status,'fechada');
      assert.equal((await pull('sanitario_agenda_resultados',`agenda_id=eq.${agenda}`)).length,1);
      assert.equal((await applied(first)).evento_id,first.payload.event.id);
    });
    await t.test('RLS pull and direct writes isolate all collaboration tables across tenants',async()=>{
      for(const table of ['sanitario_agenda_v2','sanitario_participacoes','sanitario_participacao_operacoes','sanitario_agenda_resultados']) {
        assert.equal((await pull(table,`fazenda_id=eq.${farm}`,outsider)).length,0);
      }
      const forbidden=await api('/rest/v1/sanitario_participacoes',cowboy.token,'POST',{id:randomUUID(),fazenda_id:farm,agenda_id:agenda,actor_user_id:cowboy.id,client_id:'direct'});
      assert.equal(forbidden.status,403);
    });
    await t.test('Cowboy requests; Owner rejects without creation and Manager approves only once',async()=>{
      const request=()=>manage('request_continuation',{result_id:closed.result_id,animals:reasons,reason:'Retomar pendentes'});
      const rejected=await applied(request(),cowboy);
      await applied(manage('decide_continuation',{request_id:rejected.request_id,decision:'rejected',reason:'Aguardar'}));
      assert.equal((await pull('sanitario_agenda_v2',`metadata->>source_agenda_id=eq.${agenda}`)).length,0);
      const pending=await applied(request(),cowboy);
      const decide=manage('decide_continuation',{request_id:pending.request_id,decision:'approved',reason:'Manejo autorizado',planned_for:'2026-11-03'});
      const child=await applied(decide,manager); assert.deepEqual(await applied(decide,manager),child);
      const second=await applied(request(),cowboy);
      assert.notEqual((await send(manage('decide_continuation',{request_id:second.request_id,decision:'approved',reason:'Duplicada',planned_for:'2026-11-03'}),manager)).status,'APPLIED');
      const rows=await pull('sanitario_agenda_v2',`metadata->>source_agenda_id=eq.${agenda}`);
      assert.equal(rows.length,1);assert.equal(rows[0].obrigacao_origem_agenda_id,agenda);
      assert.equal((await pull('sanitario_agenda_animais_v2',`agenda_id=eq.${child.continuation_id}`)).length,5);
      assert.equal((await pull('sanitario_continuidade_solicitacoes',`fazenda_id=eq.${farm}`,outsider)).length,0);
    });
    await t.test('late operation and ACK remain durable; explicit rejection appends result without reopening',async()=>{
      const late=group([animals[25]],randomUUID(),1);
      const r=await send(late,cowboy); assert.equal(r.status,'CONFLICT');assert.equal(r.reason_code,'SANITARIO_LATE_RECORD');
      assert.deepEqual(await send(late,cowboy),r);
      assert.equal((await pull('eventos',`id=eq.${late.payload.event.id}`)).length,0);
      await applied(manage('reconcile_late',{declaration_id:late.client_op_id,decision:'rejected',reason:'Evidência não confirmada'}),manager);
      const declaration=(await pull('sanitario_participacao_operacoes',`id=eq.${late.client_op_id}`))[0];
      assert.equal(declaration.outcome,'late');assert.equal(declaration.resolution.decision,'rejected');
      const results=await pull('sanitario_agenda_resultados',`agenda_id=eq.${agenda}&order=revision.asc`);
      assert.equal(results.length,2); assert.deepEqual(results[0].snapshot,closed.snapshot);
      assert.equal((await pull('sanitario_agenda_v2',`id=eq.${agenda}`))[0].status,'fechada');
    });
    if(process.env.A05_B04_BASELINE==='1') await t.test('baseline funcional no mesmo stack novo e descartável',()=>runBaseline(base,runOwner));
    console.log('Task-owned HTTP stack verified; all published ports loopback; real Auth/Edge/PostgREST; no existing stack used.');
  } catch (error) { failure = error; }
  finally {
    try {
      if (owner.record.dependents > 0) throw failure ? new AggregateError([failure, Error('V3_DEPENDENT_INDETERMINATE_PRESERVED')], 'V3_EXECUTION_AND_CLEANUP_FAILED') : Error('V3_DEPENDENT_INDETERMINATE_PRESERVED');
      finishV3Http(docker, run, prefix, dirCreated ? dir : null, failure); cleaned = true;
    }
    catch (error) { if (error === failure) cleaned = true; throw error; }
    finally { await owner.finish(cleaned && !owner.record.uncertain); }
  }
});
