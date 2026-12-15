// Isolated PostgreSQL contract for a calf journey command. No persistent stack.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import pg from "pg";
import { withManagedC02 } from "../../scripts/codex/run-sanitario-c02-disposable.mjs";

test("calf milestone commits event, detail and agenda once, with tenant isolation", { timeout: 600000 }, async () => {
  const failure = await withManagedC02({ scope: "p11", enableCron: true, run: async ({ port }) => {
    const db = new pg.Client({ host: "127.0.0.1", port, user: "supabase_admin", database: "rebanhosync_c02_p11" });
    await db.connect();
    let failure;
    try {
      await db.query("alter role postgres superuser");
      await db.query("set role postgres");
      for (const file of readdirSync("supabase/migrations").filter(name => name.endsWith(".sql")).sort())
        await db.query(readFileSync(`supabase/migrations/${file}`, "utf8"));
      const actor = randomUUID(), outsider = randomUUID(), farm = randomUUID(), calf = randomUUID(), mother = randomUUID(), birth = randomUUID(), agenda = randomUUID(), event = randomUUID();
      await db.query("insert into auth.users(id,email) values($1,$2),($3,$4)", [actor, `${actor}@example.test`, outsider, `${outsider}@example.test`]);
      await db.query("insert into public.fazendas(id,nome,created_by) values($1,'J13 fixture',$2)", [farm, actor]);
      await db.query("insert into public.user_fazendas(user_id,fazenda_id,role,accepted_at) values($1,$2,'owner',now())", [actor, farm]);
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J13 mother','F','ativo')", [mother, farm]);
      await db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at) values($1,$2,'reproducao',$3,'2026-05-01T15:00:00Z')", [birth, farm, mother]);
      await db.query("insert into public.eventos_reproducao(evento_id,fazenda_id,tipo,payload) values($1,$2,'parto',$3)", [birth, farm, { schema_version: 1 }]);
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento,mae_id,payload) values($1,$2,'J13 calf','F','ativo','2026-05-01',$3,$4)", [calf, farm, mother, { birth_event_id: birth }]);
      await db.query("insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload,source_evento_id,source_ref) values($1,$2,'pesagem','pesagem_d7','2026-05-08',$3,$4,$5,$6)", [agenda, farm, calf, { journey: "cria", milestone_key: "pesagem_d7" }, birth, { journey: "cria", birth_event_id: birth }]);
      const command = { contract_version: 1, fazenda_id: farm, client_tx_id: randomUUID(), client_op_id: randomUUID(), agenda_id: agenda,
        event: { id: event, dominio: "pesagem", animal_id: calf, source_task_id: agenda, occurred_at: "2026-05-08T15:00:00.000Z", client_id: "j13-test", client_recorded_at: "2026-12-01T12:00:00Z",
          payload: { journey: "cria", milestone_key: "pesagem_d7", birth_event_id: birth, mother_id: mother, occurrence_precision: "day", occurrence_date: "2026-05-08" } },
        detail: { evento_id: event, peso_kg: 38, client_op_id: randomUUID(), client_id: "j13-test", client_recorded_at: "2026-12-01T12:00:00Z" } };
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
      await assert.rejects(db.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,source_task_id,occurred_at,payload) values($1,$2,'pesagem',$3,$4,$5,$6)",
        [event, farm, calf, agenda, command.event.occurred_at, command.event.payload]), /CALF_JOURNEY_COMMAND_REQUIRED/);
      await db.query("rollback");
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
      await assert.rejects(db.query("update public.agenda_itens set status='concluido' where id=$1", [agenda]), /CALF_JOURNEY_COMMAND_REQUIRED/);
      await db.query("rollback");
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
      await assert.rejects(db.query("update public.agenda_itens set payload='{}'::jsonb, source_ref='{}'::jsonb where id=$1", [agenda]), /CALF_JOURNEY_COMMAND_REQUIRED/);
      await db.query("rollback");
      const legacyAgenda = randomUUID();
      await db.query("insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload) values($1,$2,'pesagem','pesagem_d30','2026-05-31',$3,'{}')", [legacyAgenda, farm, calf]);
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
      await assert.rejects(db.query("update public.agenda_itens set status='concluido' where id=$1", [legacyAgenda]), /CALF_JOURNEY_COMMAND_REQUIRED/);
      await db.query("rollback");
      async function invoke(user, payload) {
        await db.query("begin");
        try {
          await db.query("set local role authenticated");
          await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
          const result = (await db.query("select public.apply_calf_journey_command_v1($1::jsonb) as receipt", [payload])).rows[0].receipt;
          await db.query("commit");
          return result;
        } catch (error) { await db.query("rollback"); throw error; }
      }
      assert.equal((await invoke(outsider, command)).status, "REJECTED");
      const forged = { ...command, event: { ...command.event, payload: { ...command.event.payload, mother_id: randomUUID() } } };
      assert.notEqual((await invoke(actor, forged)).status, "APPLIED");
      assert.notEqual((await invoke(actor, { ...command, detail: { ...command.detail, peso_kg: "NaN" } })).status, "APPLIED");
      const first = await invoke(actor, command);
      assert.equal(first.status, "APPLIED", JSON.stringify(first));
      const replay = await invoke(actor, command);
      assert.equal(replay.status, "APPLIED");
      assert.equal(replay.replayed, true);
      const changed = { ...command, detail: { ...command.detail, peso_kg: 39 } };
      assert.equal((await invoke(actor, changed)).status, "CONFLICT");
      const stored = (await db.query("select a.status,a.source_evento_id,d.peso_kg from public.agenda_itens a join public.eventos e on e.id=a.source_evento_id and e.fazenda_id=a.fazenda_id join public.eventos_pesagem d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id where a.id=$1", [agenda])).rows;
      assert.equal(stored.length, 1);
      assert.equal(stored[0].status, "concluido");
      assert.equal(stored[0].source_evento_id, event);
      assert.equal(Number(stored[0].peso_kg), 38);
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
      const snapshot = (await db.query("select public.calf_journey_snapshot_v1($1,$2,$3,$4) as snapshot", [farm, event, calf, agenda])).rows[0].snapshot;
      assert.deepEqual(snapshot.receipt.command, command);
      assert.equal(snapshot.event.id, event);
      assert.equal(snapshot.weight.evento_id, event);
      assert.equal(snapshot.agenda.source_evento_id, event);
      await db.query("commit");
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [outsider]);
      await assert.rejects(db.query("select public.calf_journey_snapshot_v1($1,$2,$3,$4)", [farm, event, calf, agenda]), /CALF_JOURNEY_FORBIDDEN/);
      await db.query("rollback");
      const d30Agenda = randomUUID(), d30Event = randomUUID();
      await db.query("insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload) values($1,$2,'pesagem','pesagem_d30','2026-05-31',$3,$4)", [d30Agenda, farm, calf, { journey: "cria", milestone_key: "pesagem_d30" }]);
      const d30 = { ...command, agenda_id: d30Agenda, client_tx_id: randomUUID(), client_op_id: randomUUID(),
        event: { ...command.event, id: d30Event, source_task_id: d30Agenda, occurred_at: "2026-05-07T15:00:00.000Z",
          payload: { ...command.event.payload, milestone_key: "pesagem_d30", occurrence_date: "2026-05-07" } },
        detail: { ...command.detail, evento_id: d30Event, client_op_id: randomUUID(), peso_kg: 55 } };
      assert.equal((await invoke(actor, d30)).reason_code, "CALF_JOURNEY_CHRONOLOGY_CONFLICT");
      d30.event.occurred_at = "2026-05-31T15:00:00.000Z";
      d30.event.payload.occurrence_date = "2026-05-31";
      assert.equal((await invoke(actor, d30)).status, "APPLIED");

      // A stale movement must roll back even the movement RPC's durable conflict fact.
      const lotFrom = randomUUID(), lotTo = randomUUID(), movedCalf = randomUUID(), weanAgenda = randomUUID(), weanEvent = randomUUID(), moveEvent = randomUUID();
      await db.query("insert into public.lotes(id,fazenda_id,nome) values($1,$3,'Inicial'),($2,$3,'Recria')", [lotFrom, lotTo, farm]);
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento,lote_id) values($1,$2,'J13 moved calf','M','ativo','2026-05-01',$3)", [movedCalf, farm, lotFrom]);
      await db.query("insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload) values($1,$2,'nutricao','desmame','2026-11-27',$3,$4)", [weanAgenda, farm, movedCalf, { journey: "cria", milestone_key: "desmame" }]);
      const weanTx = randomUUID();
      const wean = { contract_version: 1, fazenda_id: farm, client_tx_id: weanTx, client_op_id: randomUUID(), agenda_id: weanAgenda,
        event: { id: weanEvent, dominio: "nutricao", animal_id: movedCalf, lote_id: lotTo, source_task_id: weanAgenda,
          occurred_at: "2026-11-27T15:00:00.000Z", client_id: "j13-test", client_recorded_at: "2026-12-01T12:00:00Z",
          payload: { journey: "cria", milestone_key: "desmame", procedimento: "desmame", destination_lote_id: lotTo,
            occurrence_precision: "day", occurrence_date: "2026-11-27" } },
        detail: { evento_id: weanEvent, alimento_nome: "Desmame", quantidade_kg: null, client_op_id: randomUUID(), client_id: "j13-test", client_recorded_at: "2026-12-01T12:00:00Z" },
        movement: { contract_version: 1, fazenda_id: farm, subject_type: "animal", subject_id: movedCalf, event_id: moveEvent,
          client_op_id: randomUUID(), client_tx_id: weanTx, movement_mode: "operational", from_lote_id: lotFrom, to_lote_id: lotTo,
          occurred_at: "2026-11-27T15:00:00.000Z", source_task_id: null,
          movement_base: { kind: "snapshot", movement_version: "1", head_event_id: null },
          payload: { journey: "cria", milestone_key: "desmame", weaning_event_id: weanEvent, client_recorded_at: "2026-12-01T12:00:00Z", occurrence_precision: "day", occurrence_date: "2026-11-27" }, detail_payload: {} } };
      const stale = await invoke(actor, wean);
      assert.equal(stale.status, "CONFLICT", JSON.stringify(stale));
      assert.equal((await db.query("select count(*)::int n from public.eventos where id=any($1::uuid[])", [[weanEvent, moveEvent]])).rows[0].n, 0);
      assert.equal((await db.query("select status from public.agenda_itens where id=$1", [weanAgenda])).rows[0].status, "agendado");
      assert.equal((await db.query("select count(*)::int n from public.animal_lot_movement_receipts where event_id=$1", [moveEvent])).rows[0].n, 0);
      wean.movement.movement_base.movement_version = "0";
      const completed = await invoke(actor, wean);
      assert.equal(completed.status, "APPLIED", JSON.stringify(completed));
      const result = (await db.query("select a.lote_id,a.payload->'weaning' as weaning,g.status,n.quantidade_kg from public.animais a join public.agenda_itens g on g.id=$2 join public.eventos_nutricao n on n.evento_id=$3 where a.id=$1", [movedCalf, weanAgenda, weanEvent])).rows[0];
      assert.equal(result.lote_id, lotTo);
      assert.equal(result.weaning.event_id, weanEvent);
      assert.equal(result.status, "concluido");
      assert.equal(result.quantidade_kg, null);
      const movementTimes = (await db.query("select e.client_recorded_at as event_recorded,d.client_recorded_at as detail_recorded from public.eventos e join public.eventos_movimentacao d on d.evento_id=e.id where e.id=$1", [moveEvent])).rows[0];
      assert.equal(movementTimes.event_recorded.toISOString(), "2026-12-01T12:00:00.000Z");
      assert.equal(movementTimes.detail_recorded.toISOString(), "2026-12-01T12:00:00.000Z");
      assert.equal((await invoke(actor, wean)).replayed, true);
      const secondAgenda = randomUUID();
      await db.query("insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload) values($1,$2,'nutricao','desmame','2026-11-28',$3,$4)", [secondAgenda, farm, movedCalf, { journey: "cria", milestone_key: "desmame" }]);
      const secondEvent = randomUUID();
      const duplicate = { ...wean, agenda_id: secondAgenda, client_tx_id: randomUUID(), client_op_id: randomUUID(), movement: undefined,
        event: { ...wean.event, id: secondEvent, source_task_id: secondAgenda, lote_id: lotTo, payload: { ...wean.event.payload, destination_lote_id: lotTo } },
        detail: { ...wean.detail, evento_id: secondEvent, client_op_id: randomUUID() } };
      assert.equal((await invoke(actor, duplicate)).reason_code, "CALF_JOURNEY_CHRONOLOGY_CONFLICT");
      const earlierMove = { ...wean.movement, event_id: randomUUID(), client_op_id: randomUUID(), client_tx_id: randomUUID(),
        from_lote_id: lotTo, to_lote_id: lotFrom, occurred_at: "2026-08-01T15:00:00.000Z", payload: {},
        movement_base: { kind: "snapshot", movement_version: "1", head_event_id: moveEvent } };
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
      const earlierResult = (await db.query("select public.apply_animal_lot_movement_v1($1::jsonb) as receipt", [earlierMove])).rows[0].receipt;
      await db.query("commit");
      assert.equal(earlierResult.status, "REJECTED", JSON.stringify(earlierResult));
      assert.equal((await db.query("select lote_id from public.animais where id=$1", [movedCalf])).rows[0].lote_id, lotTo);

      const raceCalf = randomUUID(), raceAgenda = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento) values($1,$2,'J13 race calf','F','ativo','2026-05-01')", [raceCalf, farm]);
      await db.query("insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload) values($1,$2,'pesagem','pesagem_d7','2026-05-08',$3,$4)", [raceAgenda, farm, raceCalf, { journey: "cria", milestone_key: "pesagem_d7" }]);
      const raceCommand = () => {
        const id = randomUUID();
        return { ...command, agenda_id: raceAgenda, client_tx_id: randomUUID(), client_op_id: randomUUID(),
          event: { ...command.event, id, animal_id: raceCalf, source_task_id: raceAgenda,
            payload: { journey: "cria", milestone_key: "pesagem_d7", occurrence_precision: "day", occurrence_date: "2026-05-08" } },
          detail: { ...command.detail, evento_id: id, client_op_id: randomUUID() } };
      };
      async function invokeConcurrent(payload) {
        const peer = new pg.Client({ host: "127.0.0.1", port, user: "supabase_admin", database: "rebanhosync_c02_p11" });
        await peer.connect();
        try {
          await peer.query("begin");
          await peer.query("set local role authenticated");
          await peer.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
          const reply = (await peer.query("select public.apply_calf_journey_command_v1($1::jsonb) as receipt", [payload])).rows[0].receipt;
          await peer.query("commit");
          return reply;
        } finally { await peer.end(); }
      }
      const raced = await Promise.all([invokeConcurrent(raceCommand()), invokeConcurrent(raceCommand())]);
      assert.deepEqual(raced.map(item => item.status).sort(), ["APPLIED", "CONFLICT"]);
      assert.equal((await db.query("select count(*)::int n from public.eventos where source_task_id=$1", [raceAgenda])).rows[0].n, 1);

      const newborn = randomUUID(), firstWeightId = randomUUID(), firstTx = randomUUID(), firstOp = randomUUID();
      await db.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento,mae_id,payload) values($1,$2,'J13 newborn','F','ativo','2026-05-01',$3,$4)", [newborn, farm, mother, { birth_event_id: birth, neonatal_setup: { birth_event_id: birth } }]);
      const firstWeight = { contract_version: 1, fazenda_id: farm, client_tx_id: firstTx, client_op_id: firstOp,
        event: { id: firstWeightId, dominio: "pesagem", animal_id: newborn, lote_id: null, occurred_at: "2026-05-02T15:00:00Z",
          client_id: "j13-test", client_op_id: firstOp, client_tx_id: firstTx, client_recorded_at: "2026-12-01T12:00:00Z", fazenda_id: farm,
          payload: { fase: "neonatal", birth_event_id: birth, mother_id: mother, occurrence_precision: "day", occurrence_date: "2026-05-02" } },
        detail: { evento_id: firstWeightId, peso_kg: 33, payload: {}, client_id: "j13-test", client_op_id: randomUUID(), client_tx_id: firstTx,
          client_recorded_at: "2026-12-01T12:00:00Z", fazenda_id: farm } };
      async function invokeInitial(user, payload) {
        await db.query("begin");
        try {
          await db.query("set local role authenticated");
          await db.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
          const reply = (await db.query("select public.apply_calf_initial_weight_v1($1::jsonb) as receipt", [payload])).rows[0].receipt;
          await db.query("commit");
          return reply;
        } catch (error) { await db.query("rollback"); throw error; }
      }
      assert.equal((await invokeInitial(outsider, firstWeight)).status, "REJECTED");
      await db.query("update public.animais set mae_id=$2,payload=payload||$3::jsonb where id=$1",[movedCalf,mother,{birth_event_id:birth}]);
      const lateId=randomUUID(),lateTx=randomUUID(),lateOp=randomUUID();
      const afterWeaning={ ...firstWeight, client_tx_id:lateTx,client_op_id:lateOp,
        event:{ ...firstWeight.event,id:lateId,animal_id:movedCalf,client_tx_id:lateTx,client_op_id:lateOp,
          occurred_at:'2026-11-28T15:00:00Z',payload:{ ...firstWeight.event.payload,occurrence_date:'2026-11-28' } },
        detail:{ ...firstWeight.detail,evento_id:lateId,client_tx_id:lateTx,client_op_id:randomUUID() } };
      assert.equal((await invokeInitial(actor,afterWeaning)).reason_code,'CALF_WEIGHT_AFTER_WEANING');
      assert.equal((await db.query('select count(*)::int n from public.eventos where id=$1',[lateId])).rows[0].n,0);
      assert.notEqual((await invokeInitial(actor, { ...firstWeight, detail: { ...firstWeight.detail, peso_kg: "NaN" } })).status, "APPLIED");
      assert.equal((await invokeInitial(actor, firstWeight)).status, "APPLIED");
      assert.equal((await invokeInitial(actor, firstWeight)).replayed, true);
      const firstStored = (await db.query("select a.payload->'neonatal_setup' as setup,a.payload->>'birth_event_id' as birth,d.peso_kg from public.animais a join public.eventos_pesagem d on d.evento_id=$2 where a.id=$1", [newborn, firstWeightId])).rows[0];
      assert.equal(Number(firstStored.peso_kg), 33);
      assert.equal(firstStored.setup.initial_weight_kg, 33);
      assert.equal(firstStored.setup.initial_weight_event_id, firstWeightId);
      assert.equal(firstStored.birth, birth);
      const laterTx=randomUUID(), laterOp=randomUUID(), laterId=randomUUID();
      const later={ ...firstWeight, client_tx_id:laterTx, client_op_id:laterOp,
        event:{ ...firstWeight.event, id:laterId, client_tx_id:laterTx, client_op_id:laterOp, occurred_at:'2026-07-30T15:00:00Z',
          payload:{ ...firstWeight.event.payload, fase:'desenvolvimento', journey:'cria', milestone_key:'pesagem_d90', occurrence_date:'2026-07-30' } },
        detail:{ ...firstWeight.detail, evento_id:laterId, client_tx_id:laterTx, client_op_id:randomUUID(), peso_kg:105 } };
      assert.equal((await invokeInitial(actor,later)).status,'APPLIED');
      assert.equal((await invokeInitial(actor,later)).replayed,true);
      assert.equal(Number((await db.query('select peso_kg from public.eventos_pesagem where evento_id=$1',[laterId])).rows[0].peso_kg),105);
      assert.equal((await db.query("select payload#>>'{neonatal_setup,initial_weight_event_id}' id from public.animais where id=$1",[newborn])).rows[0].id,firstWeightId);
      const duplicateLaterTx=randomUUID(), duplicateLaterOp=randomUUID(), duplicateLaterId=randomUUID();
      const duplicateLater={ ...later, client_tx_id:duplicateLaterTx, client_op_id:duplicateLaterOp,
        event:{ ...later.event, id:duplicateLaterId, client_tx_id:duplicateLaterTx, client_op_id:duplicateLaterOp },
        detail:{ ...later.detail, evento_id:duplicateLaterId, client_tx_id:duplicateLaterTx, client_op_id:randomUUID() } };
      assert.equal((await invokeInitial(actor,duplicateLater)).reason_code,'CALF_WEIGHT_MILESTONE_EXISTS');
      await db.query("begin"); await db.query("set local role authenticated"); await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
      await db.query("update public.animais set payload=jsonb_set(payload,'{neonatal_setup}', '{\"nome\":\"registro posterior\"}'::jsonb) where id=$1", [newborn]);
      await db.query("commit");
      assert.equal((await db.query("select payload#>>'{neonatal_setup,initial_weight_event_id}' as id from public.animais where id=$1", [newborn])).rows[0].id, firstWeightId);
      const duplicateFirst = { ...firstWeight, client_tx_id: randomUUID(), client_op_id: randomUUID(),
        event: { ...firstWeight.event, id: randomUUID() }, detail: { ...firstWeight.detail, evento_id: randomUUID() } };
      duplicateFirst.detail.evento_id = duplicateFirst.event.id;
      duplicateFirst.event.client_op_id = duplicateFirst.client_op_id;
      duplicateFirst.event.client_tx_id = duplicateFirst.client_tx_id;
      duplicateFirst.detail.client_tx_id = duplicateFirst.client_tx_id;
      duplicateFirst.detail.client_op_id = randomUUID();
      assert.equal((await invokeInitial(actor, duplicateFirst)).status, "CONFLICT");
      await db.query("begin"); await db.query("set local role authenticated"); await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
      await assert.rejects(db.query("update public.animais set payload=jsonb_set(payload,'{neonatal_setup,initial_weight_kg}','40') where id=$1", [newborn]), /CALF_INITIAL_WEIGHT_PROTECTED/);
      await db.query("rollback");
    } catch (error) { failure = error; }
    finally { await db.end(); }
    return failure;
  } });
  if (failure) throw failure;
});
