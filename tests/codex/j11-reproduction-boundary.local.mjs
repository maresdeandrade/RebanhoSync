// Disposable local database only. The lifecycle helper owns and removes its container.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import pg from "pg";
import { withManagedC02 } from "../../scripts/codex/run-sanitario-c02-disposable.mjs";

test("reproductive command blocks generic writes and persists the fact atomically with replay", { timeout: 600000 }, async () => {
  await withManagedC02({ scope: "p11", enableCron: true, run: async ({ port }) => {
    const db = new pg.Client({ host: "127.0.0.1", port, user: "supabase_admin", database: "rebanhosync_c02_p11" });
    await db.connect();
    let failure;
    try {
      await db.query("alter role postgres superuser");
      await db.query("set role postgres");
      for (const file of readdirSync("supabase/migrations").filter(name => name.endsWith(".sql")).sort()) {
        await db.query(readFileSync(`supabase/migrations/${file}`, "utf8"));
      }
      const user = randomUUID(), farm = randomUUID(), animal = randomUUID(), event = randomUUID();
      await db.query("insert into auth.users(id,email) values($1,$2)", [user, `${user}@example.test`]);
      await db.query("insert into public.fazendas(id,nome,created_by) values($1,'J11 fixture',$2)", [farm, user]);
      await db.query("insert into public.user_fazendas(user_id,fazenda_id,role,accepted_at) values($1,$2,'owner',now())", [user, farm]);
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 cow','F','ativo')", [animal, farm]);
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      await assert.rejects(db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at) values($1,$2,'reproducao',$3,now())", [event, farm, animal]), /REPRODUCTION_COMMAND_REQUIRED/);
      await db.query("rollback");
      const result = await db.query("select count(*)::int as n from public.eventos where id=$1", [event]);
      assert.equal(result.rows[0].n, 0);
      const bull = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,habilitado_monta) values($1,$2,'J11 bull','M','ativo',true)", [bull, farm]);
      const command = { contract_version: 1, fazenda_id: farm, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { id: event, animal_id: animal, occurred_at: "2026-02-28T15:00:00.000Z", payload: { occurrence_precision: "day", occurrence_date: "2026-02-28" } }, detail: { tipo: "IA", macho_id: bull, payload: { schema_version: 1 } } };
      command.event.observacoes = "Observação preservada";
      command.event.source_tx_id = randomUUID();
      command.event.source_client_op_id = randomUUID();
      command.event.client_id = "j11-fixture";
      command.event.client_recorded_at = "2026-03-01T15:00:00.000Z";
      command.detail.client_id = "j11-fixture";
      command.detail.client_op_id = randomUUID();
      command.detail.client_recorded_at = "2026-03-01T15:00:00.000Z";
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      const first = await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [command]);
      const replay = await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [command]);
      assert.equal(first.rows[0].receipt.status, "APPLIED");
      assert.equal(replay.rows[0].receipt.status, "APPLIED");
      await db.query("commit");
      assert.equal((await db.query("select count(*)::int as n from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id where e.id=$1", [event])).rows[0].n, 1);
      const stored = (await db.query("select e.observacoes, e.source_tx_id, e.source_client_op_id, e.client_id, e.client_recorded_at, d.client_id as detail_client_id, d.client_op_id as detail_op_id, d.client_recorded_at as detail_recorded_at from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id where e.id=$1", [event])).rows[0];
      assert.equal(stored.observacoes, command.event.observacoes);
      assert.equal(stored.source_tx_id, command.event.source_tx_id);
      assert.equal(stored.source_client_op_id, command.event.source_client_op_id);
      assert.equal(stored.client_id, command.event.client_id);
      assert.equal(stored.client_recorded_at.toISOString(), command.event.client_recorded_at);
      assert.equal(stored.detail_client_id, command.detail.client_id);
      assert.equal(stored.detail_op_id, command.detail.client_op_id);
      assert.equal(stored.detail_recorded_at.toISOString(), command.detail.client_recorded_at);
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      const snapshot = (await db.query("select public.reproduction_reconciliation_snapshot_v1($1,$2,$3) as snapshot", [farm, event, animal])).rows[0].snapshot;
      assert.deepEqual(snapshot.recibo.command, command);
      assert.equal(snapshot.evento.id, event);
      assert.equal(snapshot.detalhe.evento_id, event);
      assert.equal(snapshot.animal.id, animal);
      await db.query("commit");

      // A retry after commit must return the original receipt to an authorized
      // member, without creating a second fact; outsiders cannot replay it.
      const cowboy = randomUUID(), manager = randomUUID(), outsider = randomUUID();
      for (const id of [cowboy, manager, outsider]) {
        await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@example.test`]);
      }
      await db.query("insert into public.user_fazendas(user_id,fazenda_id,role,accepted_at) values($1,$3,'cowboy',now()),($2,$3,'manager',now())", [cowboy, manager, farm]);
      for (const [actor, expected] of [[user, "APPLIED"], [cowboy, "APPLIED"], [manager, "APPLIED"], [outsider, "REJECTED"]]) {
        await db.query("begin");
        await db.query("set local role authenticated");
        await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
        const response = (await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [command])).rows[0].receipt;
        assert.equal(response.status, expected);
        if (expected === "APPLIED") assert.equal(response.replayed, true);
        else assert.equal(response.reason_code, "REPRODUCTION_FORBIDDEN");
        await db.query("commit");
      }
      for (const [actor, expected] of [[user,"APPLIED"],[manager,"APPLIED"],[cowboy,"APPLIED"],[outsider,"REJECTED"]]) {
        const roleCow=randomUUID(), roleEvent=randomUUID();
        await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')",[roleCow,farm,`role-${roleCow}`]);
        const roleCommand={...command,client_tx_id:randomUUID(),client_op_id:randomUUID(),event:{...command.event,id:roleEvent,animal_id:roleCow},detail:{...command.detail,client_op_id:randomUUID()}};
        await db.query('begin'); await db.query('set local role authenticated');
        await db.query("select set_config('request.jwt.claim.sub',$1,true)",[actor]);
        const result=(await db.query('select public.apply_reproduction_command_v1($1::jsonb) as receipt',[roleCommand])).rows[0].receipt;
        assert.equal(result.status,expected,JSON.stringify(result));
        await db.query('commit');
        assert.equal((await db.query('select count(*)::int as n from public.eventos where id=$1',[roleEvent])).rows[0].n,expected === 'APPLIED' ? 1 : 0);
      }

      const diagnosisId = randomUUID();
      const diagnosis = { contract_version: 1, fazenda_id: farm, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { id: diagnosisId, animal_id: animal, occurred_at: "2026-03-30T15:00:00.000Z", payload: { occurrence_precision: "day", occurrence_date: "2026-03-30" } }, detail: { tipo: "diagnostico", payload: { schema_version: 1, resultado: "positivo", episode_evento_id: event } } };
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      const diagnosed = (await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [diagnosis])).rows[0].receipt;
      assert.equal(diagnosed.status, "APPLIED", JSON.stringify(diagnosed));
      await db.query("commit");

      // J12: a committed live birth must include its animal identity in the same transaction.
      const birthCow = randomUUID(), birthEvent = randomUUID(), calf = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')", [birthCow, farm, `cow-${birthCow}`]);
      const j12Birth = { contract_version: 1, fazenda_id: farm, client_tx_id: randomUUID(), client_op_id: randomUUID(),
        event: { id: birthEvent, animal_id: birthCow, occurred_at: "2026-05-01T15:00:00Z", payload: { occurrence_precision: "day", occurrence_date: "2026-05-01" } },
        detail: { tipo: "parto", payload: { schema_version: 1, data_parto_real: "2026-05-01", numero_crias: 1, resultados_crias: ["vivo"] } },
        calves: [{ id: calf, fazenda_id: farm, identificacao: `calf-${calf}`, sexo: "F", status: "ativo", mae_id: birthCow,
          data_nascimento: "2026-05-01", origem: "nascimento", payload: { generated_from: "evento_parto", birth_event_id: birthEvent, ordem_cria: 1 } }] };
      Object.assign(j12Birth.calves[0], { client_tx_id: j12Birth.client_tx_id, client_op_id: randomUUID(), client_id: "j12-fixture", client_recorded_at: "2026-05-02T12:00:00Z" });
      const invalidSire = { ...j12Birth, detail: { ...j12Birth.detail, macho_id: birthCow }, calves: [{ ...j12Birth.calves[0], pai_id: birthCow }] };
      await db.query("begin"); await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      assert.equal((await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [invalidSire])).rows[0].receipt.reason_code, "REPRODUCTION_BIRTH_SIRE_INVALID");
      await db.query("rollback");
      const foreignFarm = randomUUID(), foreignSire = randomUUID(), youngerSire = randomUUID();
      await db.query("insert into public.fazendas(id,nome,created_by) values($1,'Outra fazenda',$2)", [foreignFarm, user]);
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento) values($1,$2,$3,'M','ativo','2020-01-01'),($4,$5,$6,'M','ativo','2026-05-02')", [foreignSire, foreignFarm, `foreign-${foreignSire}`, youngerSire, farm, `young-${youngerSire}`]);
      for (const sire of [foreignSire, youngerSire]) {
        const incompatible = { ...j12Birth, detail: { ...j12Birth.detail, macho_id: sire }, calves: [{ ...j12Birth.calves[0], pai_id: sire }] };
        await db.query("begin"); await db.query("set local role authenticated");
        await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        assert.equal((await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [incompatible])).rows[0].receipt.reason_code, "REPRODUCTION_BIRTH_SIRE_INVALID");
        await db.query("rollback");
      }
      const historicalSire = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento) values($1,$2,$3,'M','vendido','2020-01-01')", [historicalSire, farm, `sire-${historicalSire}`]);
      const confirmedSireBirth = { ...j12Birth, detail: { ...j12Birth.detail, macho_id: historicalSire }, calves: [{ ...j12Birth.calves[0], pai_id: historicalSire }] };
      await db.query("begin"); await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      assert.equal((await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [confirmedSireBirth])).rows[0].receipt.status, "APPLIED");
      await db.query("rollback");
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      const birthReceipt = (await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [j12Birth])).rows[0].receipt;
      assert.equal(birthReceipt.status, "APPLIED", JSON.stringify(birthReceipt));
      await db.query("commit");
      assert.equal((await db.query("select count(*)::int as n from public.animais where id=$1 and mae_id=$2", [calf, birthCow])).rows[0].n, 1);
      await db.query("begin"); await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      await assert.rejects(db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,mae_id,origem,payload) values($1,$2,$3,'F','ativo',$4,'nascimento',$5)",
        [randomUUID(), farm, `orphan-${randomUUID()}`, birthCow, { generated_from: "evento_parto", birth_event_id: birthEvent }]), /REPRODUCTION_BIRTH_COMMAND_REQUIRED/);
      await db.query("rollback");
      await db.query("begin"); await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      await assert.rejects(db.query("update public.animais set mae_id=null where id=$1", [calf]), /REPRODUCTION_BIRTH_IDENTITY_IMMUTABLE/);
      await db.query("rollback");
      await db.query("begin"); await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      await assert.rejects(db.query("update public.animais set payload=$2 where id=$1", [birthCow, { generated_from: "evento_parto", birth_event_id: birthEvent }]), /REPRODUCTION_BIRTH_IDENTITY_IMMUTABLE/);
      await db.query("rollback");

      const nextService = (cow, id, date) => ({ contract_version: 1, fazenda_id: farm, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { id, animal_id: cow, occurred_at: `${date}T15:00:00.000Z`, payload: { occurrence_precision: "day", occurrence_date: date } }, detail: { tipo: "IA", macho_id: bull, payload: { schema_version: 1 } } });
      const execute = async (value) => {
        await db.query("begin");
        await db.query("set local role authenticated");
        await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        const receipt = (await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [value])).rows[0].receipt;
        await db.query("commit");
        return receipt;
      };
      assert.equal((await execute(j12Birth)).replayed, true, "lost ACK must replay the same birth");
      assert.equal((await db.query("select count(*)::int as n from public.animais where id=$1", [calf])).rows[0].n, 1);
      const correctionId = randomUUID();
      const birthCorrection = { ...j12Birth, client_tx_id: randomUUID(), client_op_id: randomUUID(),
        event: { ...j12Birth.event, id: correctionId, corrige_evento_id: birthEvent, observacoes: "observação corrigida",
          payload: { ...j12Birth.event.payload, reproduction_correction: { nature: "correction", corrected_event_id: birthEvent } } },
        calves: [] };
      assert.equal((await execute({ ...birthCorrection, detail: { ...birthCorrection.detail, payload: { ...birthCorrection.detail.payload, numero_crias: 2 } } })).reason_code,
        "REPRODUCTION_BIRTH_CORRECTION_INVALID");
      assert.equal((await execute({ ...birthCorrection, detail: { ...birthCorrection.detail, macho_id: bull } })).reason_code,
        "REPRODUCTION_BIRTH_CORRECTION_INVALID", "a correction cannot invent paternity");
      assert.equal((await execute({ ...birthCorrection, event: { ...birthCorrection.event,
        payload: { reproduction_correction: { nature: "correction", corrected_event_id: birthEvent } } } })).reason_code,
        "REPRODUCTION_BIRTH_CORRECTION_INVALID", "a correction cannot turn a day into an exact time");
      assert.equal((await execute(birthCorrection)).status, "APPLIED");
      assert.equal((await db.query("select count(*)::int as n from public.animais where id=$1", [calf])).rows[0].n, 1);
      const collisionCow = randomUUID(), collisionEvent = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')", [collisionCow, farm, `collision-${collisionCow}`]);
      const collision = { ...j12Birth, client_tx_id: randomUUID(), client_op_id: randomUUID(),
        event: { ...j12Birth.event, id: collisionEvent, animal_id: collisionCow },
        calves: [{ ...j12Birth.calves[0], mae_id: collisionCow, payload: { ...j12Birth.calves[0].payload, birth_event_id: collisionEvent } }] };
      collision.calves[0].client_tx_id = collision.client_tx_id;
      assert.equal((await execute(collision)).status, "CONFLICT");
      assert.equal((await db.query("select count(*)::int as n from public.eventos where id=$1", [collisionEvent])).rows[0].n, 0, "calf collision must roll back event and receipt");
      assert.equal((await db.query("select count(*)::int as n from public.reproduction_command_receipts where event_id=$1", [collisionEvent])).rows[0].n, 0);
      const mixedCow = randomUUID(), mixedEvent = randomUUID(), mixedCalf = randomUUID(), mixedTx = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')", [mixedCow, farm, `mixed-${mixedCow}`]);
      const mixed = { ...j12Birth, client_tx_id: mixedTx, client_op_id: randomUUID(),
        event: { ...j12Birth.event, id: mixedEvent, animal_id: mixedCow },
        detail: { ...j12Birth.detail, payload: { ...j12Birth.detail.payload, numero_crias: 2, resultados_crias: ["natimorto", "vivo"] } },
        calves: [{ ...j12Birth.calves[0], id: mixedCalf, identificacao: `mixed-calf-${mixedCalf}`, mae_id: mixedCow, client_tx_id: mixedTx,
          client_op_id: randomUUID(), payload: { generated_from: "evento_parto", birth_event_id: mixedEvent, ordem_cria: 2 } }] };
      assert.equal((await execute(mixed)).status, "APPLIED");
      assert.equal((await db.query("select count(*)::int n from public.animais where payload->>'birth_event_id'=$1", [mixedEvent])).rows[0].n, 1);
      const noLiveCow = randomUUID(), noLiveEvent = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')", [noLiveCow, farm, `no-live-${noLiveCow}`]);
      const noLive = { ...j12Birth, client_tx_id: randomUUID(), client_op_id: randomUUID(),
        event: { ...j12Birth.event, id: noLiveEvent, animal_id: noLiveCow },
        detail: { ...j12Birth.detail, payload: { ...j12Birth.detail.payload, resultados_crias: ["natimorto"], detalhes_natimortos: [{ ordem: 1, sexo: "M" }] } }, calves: [] };
      assert.equal((await execute(noLive)).status, "APPLIED");
      assert.equal((await db.query("select count(*)::int n from public.animais where payload->>'birth_event_id'=$1", [noLiveEvent])).rows[0].n, 0);
      assert.deepEqual((await db.query("select payload->'detalhes_natimortos' as detalhes from public.eventos_reproducao where evento_id=$1", [noLiveEvent])).rows[0].detalhes, [{ ordem: 1, sexo: "M" }]);
      const stillbornCorrection = { ...noLive, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { ...noLive.event,
        id: randomUUID(), corrige_evento_id: noLiveEvent, observacoes: "observação corrigida",
        payload: { ...noLive.event.payload, reproduction_correction: { nature: "correction", corrected_event_id: noLiveEvent } } } };
      assert.equal((await execute({ ...stillbornCorrection, detail: { ...stillbornCorrection.detail, payload: { ...stillbornCorrection.detail.payload,
        detalhes_natimortos: [{ ordem: 1, sexo: "F" }] } } })).reason_code, "REPRODUCTION_BIRTH_CORRECTION_INVALID");
      assert.equal((await execute(stillbornCorrection)).status, "APPLIED");
      const stillbornCorrection2 = { ...stillbornCorrection, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: {
        ...stillbornCorrection.event, id: randomUUID(), corrige_evento_id: stillbornCorrection.event.id,
        payload: { ...stillbornCorrection.event.payload, reproduction_correction: { nature: "correction", corrected_event_id: stillbornCorrection.event.id } } } };
      assert.equal((await execute(stillbornCorrection2)).status, "APPLIED");
      assert.deepEqual((await db.query("select payload->'detalhes_natimortos' detalhes from public.eventos_reproducao where evento_id=$1", [stillbornCorrection2.event.id])).rows[0].detalhes, [{ ordem: 1, sexo: "M" }]);
      const badStillbornCow = randomUUID(), badStillbornEvent = randomUUID(), badStillbornTx = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')", [badStillbornCow, farm, `bad-stillborn-${badStillbornCow}`]);
      const badStillborn = { ...noLive, client_tx_id: badStillbornTx, client_op_id: randomUUID(),
        event: { ...noLive.event, id: badStillbornEvent, animal_id: badStillbornCow },
        detail: { ...noLive.detail, payload: { ...noLive.detail.payload, detalhes_natimortos: [{ ordem: 2, sexo: "M" }] } } };
      assert.equal((await execute(badStillborn)).status, "REJECTED", "stillborn detail must refer to an actual stillborn result");
      assert.equal((await db.query("select count(*)::int n from public.eventos where id=$1", [badStillbornEvent])).rows[0].n, 0);
      for (const details of [[{ ordem: 1, sexo: "X" }], [{ ordem: 1, sexo: "M" }, { ordem: 1, sexo: "F" }], [{ ordem: "1.5", sexo: "M" }]]) {
        const malformed = { ...badStillborn, event: { ...badStillborn.event, id: randomUUID() }, client_tx_id: randomUUID(), client_op_id: randomUUID(),
          detail: { ...badStillborn.detail, payload: { ...badStillborn.detail.payload, detalhes_natimortos: details } } };
        assert.equal((await execute(malformed)).status, "REJECTED");
        assert.equal((await db.query("select count(*)::int n from public.eventos where id=$1", [malformed.event.id])).rows[0].n, 0);
      }
      const raceCow = randomUUID(), raceService = randomUUID(), raceBirth = randomUUID(), raceBirthTx = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')", [raceCow, farm, `race-${raceCow}`]);
      assert.equal((await execute(nextService(raceCow, raceService, "2025-07-22"))).status, "APPLIED");
      const raceBirthCommand = { ...noLive, client_tx_id: raceBirthTx, client_op_id: randomUUID(),
        event: { ...noLive.event, id: raceBirth, animal_id: raceCow },
        detail: { ...noLive.detail, payload: { ...noLive.detail.payload, episode_evento_id: raceService } } };
      assert.equal((await execute(raceBirthCommand)).status, "APPLIED");
      const revisionBeforeLaterFact = (await db.query("select revision from public.animais where id=$1", [raceCow])).rows[0].revision;
      await db.query("begin"); await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      assert.equal((await db.query("update public.animais set payload=$2,client_tx_id=$3 where id=$1 and revision=$4", [raceCow, { taxonomy_facts: { schema_version: 1, prenhez_confirmada: false, data_ultimo_parto: "2026-05-01" } }, raceBirthTx, revisionBeforeLaterFact])).rowCount, 1);
      await db.query("rollback");
      const raceOther = new pg.Client({ host: "127.0.0.1", port, user: "supabase_admin", database: "rebanhosync_c02_p11" });
      await raceOther.connect();
      try {
        await raceOther.query("begin"); await raceOther.query("set local role authenticated");
        await raceOther.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        assert.equal((await raceOther.query("select public.apply_reproduction_command_v1($1::jsonb) receipt", [nextService(raceCow, randomUUID(), "2026-06-20")])).rows[0].receipt.status, "APPLIED");
        await raceOther.query("reset role");
        const pid = (await db.query("select pg_backend_pid() pid")).rows[0].pid;
        await db.query("begin"); await db.query("set local role authenticated");
        await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        const pendingProjection = db.query("update public.animais set payload=$2,client_tx_id=$3 where id=$1 and revision=$4", [raceCow, { taxonomy_facts: { schema_version: 1, prenhez_confirmada: false, data_ultimo_parto: "2026-05-01" } }, raceBirthTx, revisionBeforeLaterFact]).then(() => null, error => error);
        let waiting = false;
        for (let i = 0; i < 100 && !waiting; i++) {
          waiting = (await raceOther.query("select wait_event_type='Lock' waiting from pg_stat_activity where pid=$1", [pid])).rows[0]?.waiting === true;
          if (!waiting) await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.equal(waiting, true, "projection must wait for the reproductive transaction");
        await raceOther.query("commit");
        const projectionError = await pendingProjection;
        assert.match(projectionError?.message ?? "", /REPRODUCTION_PROJECTION_STALE/);
        await db.query("rollback");
        assert.equal((await db.query("select revision from public.animais where id=$1", [raceCow])).rows[0].revision, revisionBeforeLaterFact);
        const historyIds = (await db.query("select jsonb_agg(id::text order by id::text) ids from public.eventos where fazenda_id=$1 and animal_id=$2 and dominio='reproducao' and deleted_at is null", [farm, raceCow])).rows[0].ids;
        await db.query("begin"); await db.query("set local role authenticated");
        await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        const rebuilt = { taxonomy_facts: { schema_version: 1, data_ultimo_parto: "2026-05-01" }, __reproduction_history_ids: historyIds };
        assert.equal((await db.query("update public.animais set payload=$2,client_tx_id=$3 where id=$1 and revision=$4", [raceCow, rebuilt, raceBirthTx, revisionBeforeLaterFact])).rowCount, 1);
        assert.equal((await db.query("select payload ? '__reproduction_history_ids' stored from public.animais where id=$1", [raceCow])).rows[0].stored, false);
        await db.query("rollback");
        await db.query("begin"); await db.query("set local role authenticated");
        await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        await assert.rejects(db.query("update public.animais set payload=$2,client_tx_id=$3 where id=$1 and revision=$4", [raceCow, { ...rebuilt, __reproduction_history_ids: historyIds.slice(0, -1) }, raceBirthTx, revisionBeforeLaterFact]), /REPRODUCTION_PROJECTION_STALE/);
        await db.query("rollback");
        await raceOther.query("begin"); await raceOther.query("set local role authenticated");
        await raceOther.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        assert.equal((await raceOther.query("select public.apply_reproduction_command_v1($1::jsonb) receipt", [nextService(raceCow, randomUUID(), "2026-07-20")])).rows[0].receipt.status, "APPLIED");
        await raceOther.query("commit");
        await db.query("begin"); await db.query("set local role authenticated");
        await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        await assert.rejects(db.query("update public.animais set payload=$2,client_tx_id=$3 where id=$1 and revision=$4", [raceCow, rebuilt, raceBirthTx, revisionBeforeLaterFact]), /REPRODUCTION_PROJECTION_STALE/);
        await db.query("rollback");
      } finally { await raceOther.end(); }
      const concurrentBirthCow = randomUUID(), concurrentBirthEvent = randomUUID(), concurrentCalf = randomUUID(), concurrentTx = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')", [concurrentBirthCow, farm, `concurrent-birth-${concurrentBirthCow}`]);
      const concurrentBirth = { ...j12Birth, client_tx_id: concurrentTx, client_op_id: randomUUID(),
        event: { ...j12Birth.event, id: concurrentBirthEvent, animal_id: concurrentBirthCow },
        calves: [{ ...j12Birth.calves[0], id: concurrentCalf, identificacao: `concurrent-calf-${concurrentCalf}`, mae_id: concurrentBirthCow,
          client_tx_id: concurrentTx, client_op_id: randomUUID(), payload: { generated_from: "evento_parto", birth_event_id: concurrentBirthEvent, ordem_cria: 1 } }] };
      const concurrentDb = new pg.Client({ host: "127.0.0.1", port, user: "supabase_admin", database: "rebanhosync_c02_p11" });
      await concurrentDb.connect();
      try {
        const executeConcurrent = async connection => {
          await connection.query("begin"); await connection.query("set local role authenticated");
          await connection.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
          const receipt = (await connection.query("select public.apply_reproduction_command_v1($1::jsonb) receipt", [concurrentBirth])).rows[0].receipt;
          await connection.query("commit"); return receipt;
        };
        const receipts = await Promise.all([executeConcurrent(db), executeConcurrent(concurrentDb)]);
        assert.deepEqual(receipts.map(receipt => receipt.status), ["APPLIED", "APPLIED"]);
        assert.equal(receipts.filter(receipt => receipt.replayed).length, 1);
        assert.equal((await db.query("select count(*)::int n from public.animais where id=$1", [concurrentCalf])).rows[0].n, 1);
      } finally { await concurrentDb.end(); }
      assert.equal((await execute(nextService(animal, randomUUID(), "2026-04-01"))).status, "REJECTED", "confirmed pregnancy must be preserved");
      const openCow = randomUUID(), firstService = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 open cow','F','ativo')", [openCow, farm]);
      assert.equal((await execute(nextService(openCow, firstService, "2026-01-01"))).status, "APPLIED");
      const negative = { ...diagnosis, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { ...diagnosis.event, id: randomUUID(), animal_id: openCow, occurred_at: "2026-02-01T15:00:00.000Z", payload: { occurrence_precision: "day", occurrence_date: "2026-02-01" } }, detail: { tipo: "diagnostico", payload: { schema_version: 1, resultado: "negativo", episode_evento_id: firstService } } };
      assert.equal((await execute(negative)).status, "APPLIED");
      const nextEpisode = randomUUID();
      const newService = await execute(nextService(openCow, nextEpisode, "2026-03-01"));
      assert.equal(newService.status, "APPLIED", JSON.stringify(newService));
      const invalidCow = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 invalid input cow','F','ativo')", [invalidCow, farm]);
      const missingVersion = nextService(invalidCow, randomUUID(), "2026-04-01");
      delete missingVersion.contract_version;
      assert.equal((await execute(missingVersion)).status, "REJECTED", "contract version must be explicit");
      const missingDate = nextService(invalidCow, randomUUID(), "2026-04-02");
      delete missingDate.event.payload.occurrence_date;
      assert.equal((await execute(missingDate)).status, "REJECTED", "day precision requires its civil date");
      assert.equal((await execute(nextService(invalidCow, randomUUID(), "2100-01-01"))).status, "REJECTED", "a future fact cannot be recorded as performed");
      const tombstone = nextService(invalidCow, randomUUID(), "2026-04-01");
      tombstone.event.deleted_at = "2026-04-02T00:00:00Z";
      assert.equal((await execute(tombstone)).status, "REJECTED", "a tombstoned input must not be resurrected as an active fact");
      const wrongDomain = nextService(invalidCow, randomUUID(), "2026-04-01");
      wrongDomain.event.dominio = "sanitario";
      assert.equal((await execute(wrongDomain)).status, "REJECTED", "the command must not silently change the input domain");
      const youngCow = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento) values($1,$2,'J11 young cow','F','ativo','2026-04-01')", [youngCow, farm]);
      assert.equal((await execute(nextService(youngCow, randomUUID(), "2026-03-01"))).status, "REJECTED", "a fact cannot precede the animal's recorded birth");
      const dppCow = randomUUID(), dppEpisode = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 DPP cow','F','ativo')", [dppCow, farm]);
      assert.equal((await execute(nextService(dppCow, dppEpisode, "2026-01-01"))).status, "APPLIED");
      const invalidDpp = { ...diagnosis, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { ...diagnosis.event, id: randomUUID(), animal_id: dppCow }, detail: { tipo: "diagnostico", payload: { schema_version: 1, resultado: "positivo", episode_evento_id: dppEpisode, data_prevista_parto: "2026-02-30" } } };
      assert.equal((await execute(invalidDpp)).status, "REJECTED", "an invalid calendar date cannot become a factual prediction");

      const timedCow = randomUUID(), timedEpisode = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 timed cow','F','ativo')", [timedCow, farm]);
      assert.equal((await execute(nextService(timedCow, timedEpisode, "2026-01-01"))).status, "APPLIED");
      const timedNegative = { ...negative, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { id: randomUUID(), animal_id: timedCow, occurred_at: "2026-02-01T12:00:00.000Z", payload: {} }, detail: { tipo: "diagnostico", payload: { schema_version: 1, resultado: "negativo", episode_evento_id: timedEpisode } } };
      assert.equal((await execute(timedNegative)).status, "APPLIED");
      const timedNext = nextService(timedCow, randomUUID(), "2026-02-01");
      timedNext.event.occurred_at = "2026-02-01T15:00:00.000Z";
      timedNext.event.payload = {};
      const timedResult = await execute(timedNext);
      assert.equal(timedResult.status, "APPLIED", `known same-day instants must be ordered: ${JSON.stringify(timedResult)}`);

      const dayCow = randomUUID(), dayEpisode = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 day precision cow','F','ativo')", [dayCow, farm]);
      assert.equal((await execute(nextService(dayCow, dayEpisode, "2026-04-01"))).status, "APPLIED");
      const dayDiagnosis = { ...negative, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { id: randomUUID(), animal_id: dayCow, occurred_at: "2026-04-01T11:00:00.000Z", payload: { occurrence_precision: "day", occurrence_date: "2026-04-01" } }, detail: { tipo: "diagnostico", payload: { schema_version: 1, resultado: "negativo", episode_evento_id: dayEpisode } } };
      assert.equal((await execute(dayDiagnosis)).status, "APPLIED", "episode link establishes causal order without an invented hour");
      assert.equal((await execute(nextService(dayCow, randomUUID(), "2026-04-01"))).status, "REJECTED", "independent day-only events cannot be ordered by representative timestamps");
      const malformedCow=randomUUID(), malformedService=randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 malformed history cow','F','ativo')",[malformedCow,farm]);
      await db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at,payload) values($1,$2,'reproducao',$3,'2026-01-01T15:00:00Z',$4::jsonb)",[malformedService,farm,malformedCow,{occurrence_precision:'day',occurrence_date:'2026-01-02'}]);
      await db.query("insert into public.eventos_reproducao(evento_id,fazenda_id,tipo,macho_id,payload) values($1,$2,'IA',$3,'{}'::jsonb)",[malformedService,farm,bull]);
      const malformedHistoryDiagnosis={...negative,client_tx_id:randomUUID(),client_op_id:randomUUID(),event:{...negative.event,id:randomUUID(),animal_id:malformedCow},detail:{tipo:'diagnostico',payload:{schema_version:1,resultado:'negativo',episode_evento_id:malformedService}}};
      assert.equal((await execute(malformedHistoryDiagnosis)).status,'REJECTED','an inconsistent historical day must not be silently reinterpreted');
      assert.equal((await db.query("select has_function_privilege('authenticated','public.apply_reproduction_command_v1_core(jsonb)','execute') as allowed")).rows[0].allowed,false,'the checked entry point must not be bypassed');
      const replayCow=randomUUID(), replayEvent=randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 later invalid cow','F','ativo')",[replayCow,farm]);
      const beforeMalformed=nextService(replayCow,replayEvent,'2026-01-01');
      assert.equal((await execute(beforeMalformed)).status,'APPLIED');
      await db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at,payload) values($1,$2,'reproducao',$3,'2026-03-01T15:00:00Z',$4::jsonb)",[randomUUID(),farm,replayCow,{occurrence_precision:'day',occurrence_date:'2026-03-02'}]);
      assert.equal((await execute(beforeMalformed)).replayed,true,'a later invalid fact must not erase an existing receipt');
      const correction = nextService(invalidCow, randomUUID(), "2026-05-01");
      correction.event.corrige_evento_id = diagnosisId;
      const correctionResult = await execute(correction);
      assert.equal(correctionResult.status, "REJECTED", "until supported, correction identity must not be silently discarded");

      const correctedCow = randomUUID(), historicalService = randomUUID(), originalDiagnosis = randomUUID(), correctedDiagnosis = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 corrected cow','F','ativo')", [correctedCow, farm]);
      await db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at) values($1,$3,'reproducao',$4,'2026-01-01T15:00:00Z'),($2,$3,'reproducao',$4,'2026-02-01T15:00:00Z')", [historicalService, originalDiagnosis, farm, correctedCow]);
      await db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at,corrige_evento_id,payload) values($1,$2,'reproducao',$3,'2026-02-01T15:00:00Z',$4,$5::jsonb)", [correctedDiagnosis, farm, correctedCow, originalDiagnosis, { reproduction_correction: { nature: "correction", corrected_event_id: originalDiagnosis } }]);
      await db.query("insert into public.eventos_reproducao(evento_id,fazenda_id,tipo,macho_id,payload) values($1,$4,'IA',$5,$6::jsonb),($2,$4,'diagnostico',null,$7::jsonb),($3,$4,'diagnostico',null,$8::jsonb)", [historicalService, originalDiagnosis, correctedDiagnosis, farm, bull, { schema_version: 1 }, { schema_version: 1, resultado: "positivo", episode_evento_id: historicalService }, { schema_version: 1, resultado: "negativo", episode_evento_id: historicalService }]);
      const afterCorrection = await execute(nextService(correctedCow, randomUUID(), "2026-03-01"));
      assert.equal(afterCorrection.status, "APPLIED", `the corrected historical fact determines the episode: ${JSON.stringify(afterCorrection)}`);

      const correctedId = randomUUID();
      const correctionCommand = { ...diagnosis, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { ...diagnosis.event, id: correctedId, corrige_evento_id: diagnosisId, payload: { ...diagnosis.event.payload, reproduction_correction: { nature: "correction", corrected_event_id: diagnosisId } } }, detail: { tipo: "diagnostico", payload: { schema_version: 1, resultado: "negativo", episode_evento_id: event } } };
      const correctedReceipt = await execute(correctionCommand);
      assert.equal(correctedReceipt.status, "APPLIED", JSON.stringify(correctedReceipt));
      assert.equal((await db.query("select corrige_evento_id from public.eventos where id=$1", [correctedId])).rows[0].corrige_evento_id, diagnosisId);
      assert.equal((await execute({ ...correctionCommand, client_op_id: randomUUID(), client_tx_id: randomUUID(), event: { ...correctionCommand.event, id: randomUUID() } })).status, "REJECTED", "correction chains cannot branch");
      assert.equal((await execute(nextService(animal, randomUUID(), "2026-04-01"))).status, "APPLIED", "negative correction releases the episode for a new service");

      const lossId = randomUUID();
      const loss = { ...negative, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { id: lossId, animal_id: openCow, occurred_at: "2026-04-01T15:00:00.000Z", payload: {} }, detail: { tipo: "aborto", payload: { schema_version: 1, episode_evento_id: nextEpisode } } };
      assert.equal((await execute(loss)).status, "APPLIED", "loss writer must remain supported");
      const birthEpisode = randomUUID();
      assert.equal((await execute(nextService(openCow, birthEpisode, "2026-05-01"))).status, "APPLIED");
      const birth = { ...loss, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { id: randomUUID(), animal_id: openCow, occurred_at: "2026-10-01T15:00:00.000Z", payload: {} }, detail: { tipo: "parto", payload: { schema_version: 1, episode_evento_id: birthEpisode } } };
      assert.equal((await execute(birth)).reason_code, "REPRODUCTION_BIRTH_INVALID", "legacy birth without outcomes must fail closed");
      const unlinkedCow = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 historical birth cow','F','ativo')", [unlinkedCow, farm]);
      const unlinkedBirth = { ...birth, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { ...birth.event, id: randomUUID(), animal_id: unlinkedCow }, detail: { tipo: "parto", payload: { schema_version: 1, episode_link_method: "unlinked", data_parto_real: "2026-10-01", numero_crias: 1, resultados_crias: ["natimorto"] } }, calves: [] };
      assert.equal((await execute(unlinkedBirth)).status, "APPLIED", "a historical birth with no known episode remains a factual event");

      const rollbackCow = randomUUID(), rollbackEvent = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 rollback cow','F','ativo')", [rollbackCow, farm]);
      await db.query("begin"); await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
      assert.equal((await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [nextService(rollbackCow, rollbackEvent, "2026-01-01")])).rows[0].receipt.status, "APPLIED");
      await db.query("rollback");
      assert.equal((await db.query("select count(*)::int as n from public.eventos where id=$1", [rollbackEvent])).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from public.eventos_reproducao where evento_id=$1", [rollbackEvent])).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from public.reproduction_command_receipts where event_id=$1", [rollbackEvent])).rows[0].n, 0);

      const concurrentCow = randomUUID(), concurrentEpisode = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 concurrent cow','F','ativo')", [concurrentCow, farm]);
      assert.equal((await execute(nextService(concurrentCow, concurrentEpisode, "2026-01-01"))).status, "APPLIED");
      const concurrentDiagnosis = { ...diagnosis, client_tx_id: randomUUID(), client_op_id: randomUUID(), event: { id: randomUUID(), animal_id: concurrentCow, occurred_at: "2026-02-01T15:00:00.000Z", payload: {} }, detail: { tipo: "diagnostico", payload: { schema_version: 1, resultado: "positivo", episode_evento_id: concurrentEpisode } } };
      const concurrentService = nextService(concurrentCow, randomUUID(), "2026-03-01");
      const secondConnection = new pg.Client({ host: "127.0.0.1", port, user: "supabase_admin", database: "rebanhosync_c02_p11" });
      await secondConnection.connect();
      try {
        const holderPid = (await db.query("select pg_backend_pid() as pid")).rows[0].pid;
        const waiterPid = (await secondConnection.query("select pg_backend_pid() as pid")).rows[0].pid;
        await db.query("begin"); await db.query("set local role authenticated"); await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        assert.equal((await db.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [concurrentDiagnosis])).rows[0].receipt.status, "APPLIED");
        await secondConnection.query("begin"); await secondConnection.query("set local role authenticated"); await secondConnection.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
        const pendingService = secondConnection.query("select public.apply_reproduction_command_v1($1::jsonb) as receipt", [concurrentService]);
        let blocked = false;
        for (let attempt = 0; attempt < 100 && !blocked; attempt++) {
          blocked = (await db.query("select $1 = any(pg_blocking_pids($2)) as blocked", [holderPid, waiterPid])).rows[0].blocked;
          if (!blocked) await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.equal(blocked, true, "the second transaction must wait on the first animal lock");
        await db.query("commit");
        assert.equal((await pendingService).rows[0].receipt.status, "REJECTED", "concurrent service must observe the committed positive diagnosis");
        await secondConnection.query("commit");
      } finally { await secondConnection.end(); }

      const partialCow = randomUUID(), partialId = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 partial cow','F','ativo')", [partialCow, farm]);
      const partial = nextService(partialCow, partialId, "2026-01-01");
      partial.event.client_id = "legacy-client"; partial.event.client_recorded_at = "2026-01-02T12:00:00.000Z";
      partial.event.client_op_id = partial.client_op_id; partial.event.client_tx_id = partial.client_tx_id;
      await db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at,payload,client_id,client_op_id,client_tx_id,client_recorded_at) values($1,$2,'reproducao',$3,$4,$5::jsonb,$6,$7,$8,$9)", [partialId, farm, partialCow, partial.event.occurred_at, partial.event.payload, partial.event.client_id, partial.client_op_id, partial.client_tx_id, partial.event.client_recorded_at]);
      const completedPartial = await execute(partial);
      assert.equal(completedPartial.status, "APPLIED", `an identical committed base fact can be completed atomically: ${JSON.stringify(completedPartial)}`);
      assert.equal((await db.query("select count(*)::int as n from public.eventos_reproducao where evento_id=$1", [partialId])).rows[0].n, 1);
      assert.equal((await execute(partial)).replayed, true);
      const mismatchCow = randomUUID(), mismatchId = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J11 mismatch cow','F','ativo')", [mismatchCow, farm]);
      const mismatch = nextService(mismatchCow, mismatchId, "2026-01-01");
      mismatch.event.client_id = "legacy-client"; mismatch.event.client_recorded_at = "2026-01-02T12:00:00.000Z";
      mismatch.event.client_op_id = mismatch.client_op_id; mismatch.event.client_tx_id = mismatch.client_tx_id;
      await db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at,payload,client_id,client_op_id,client_tx_id,client_recorded_at,observacoes) values($1,$2,'reproducao',$3,$4,$5::jsonb,$6,$7,$8,$9,'original')", [mismatchId, farm, mismatchCow, mismatch.event.occurred_at, mismatch.event.payload, mismatch.event.client_id, mismatch.client_op_id, mismatch.client_tx_id, mismatch.event.client_recorded_at]);
      assert.equal((await execute(mismatch)).status, "CONFLICT", "an existing base fact with divergent content is not adopted");
      assert.equal((await db.query("select count(*)::int as n from public.eventos_reproducao where evento_id=$1", [mismatchId])).rows[0].n, 0);
    } catch (error) { failure = error; }
    finally { await db.end(); }
    if (failure) {
      // Connection has closed; tell the managed lifecycle that no child remains.
      failure.status = 1;
      throw failure;
    }
  } });
});
