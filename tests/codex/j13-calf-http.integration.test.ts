/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { afterAll, expect, it, vi } from "vitest";
import pg from "pg";
import { db } from "@/lib/offline/db";
import { establishLocalOwnership } from "@/lib/offline/ownership";
import { setActiveFarmId } from "@/lib/storage";
import { processGesture } from "@/lib/offline/syncWorker";
import { supabase } from "@/lib/supabase";
import { registerCalfFollowupWeight, registerCalfJourneyGesture } from "@/lib/reproduction/registerCalfJourney";
import { registerPostPartumGesture } from "@/lib/reproduction/registerPostPartum";
import { buildCalfJourneyAgendaOps } from "@/lib/reproduction/calfJourney";
import { createGesture } from "@/lib/offline/ops";
import { executeSanitaryAgendaV2 } from "@/lib/sanitario/execution/sanitaryAgendaExecutionV2";
import { manageSanitaryAgendaV3 } from "@/lib/sanitario/execution/sanitaryCollaborationV3";

const dbUrl = process.env.J11_TEST_DB_URL;
const database = dbUrl ? new pg.Client({ connectionString: dbUrl }) : null;
const nativeFetch = globalThis.fetch;
afterAll(async () => { globalThis.fetch = nativeFetch; await database?.end(); db.close(); vi.unstubAllGlobals(); });

it.skipIf(!dbUrl || process.env.J11_TEST_DISPOSABLE !== "1")("calf command survives lost ACK and reconciles Dexie through real Edge and PostgreSQL", async () => {
  expect(new URL(dbUrl!).hostname).toBe("127.0.0.1");
  vi.stubGlobal("crypto", webcrypto);
  await database!.connect();
  const credentials = { email: `${crypto.randomUUID()}@example.test`, password: `${crypto.randomUUID()}Aa1!` };
  const signed = await supabase.auth.signUp(credentials);
  expect(signed.error).toBeNull(); expect(signed.data.session).toBeTruthy();
  const farm = crypto.randomUUID(), mother = crypto.randomUUID(), birth = crypto.randomUUID(), calf = crypto.randomUUID(), agenda = crypto.randomUUID(), lotFrom = crypto.randomUUID(), lotTo = crypto.randomUUID();
  await database!.query("insert into public.fazendas(id,nome) values($1,'J13 HTTP fixture')", [farm]);
  await database!.query("insert into public.user_fazendas(user_id,fazenda_id,role,accepted_at) values($1,$2,'owner',now())", [signed.data.user!.id, farm]);
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'J13 mother','F','ativo')", [mother, farm]);
  await database!.query("insert into public.eventos(id,fazenda_id,dominio,animal_id,occurred_at) values($1,$2,'reproducao',$3,'2026-05-01T15:00:00Z')", [birth, farm, mother]);
  await database!.query("insert into public.eventos_reproducao(evento_id,fazenda_id,tipo,payload) values($1,$2,'parto',$3)", [birth, farm, { schema_version: 1 }]);
  await database!.query("insert into public.lotes(id,fazenda_id,nome) values($1,$3,'Inicial'),($2,$3,'Recria')", [lotFrom, lotTo, farm]);
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento,mae_id,payload,lote_id) values($1,$2,'J13 calf','F','ativo','2026-05-01',$3,$4,$5)", [calf, farm, mother, { birth_event_id: birth }, lotFrom]);
  await database!.query("insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload,source_evento_id,source_ref) values($1,$2,'pesagem','pesagem_d7','2026-05-08',$3,$4,$5,$6)", [agenda, farm, calf, { journey: "cria", milestone_key: "pesagem_d7" }, birth, { journey: "cria", birth_event_id: birth }]);
  await establishLocalOwnership(signed.data.session!); setActiveFarmId(farm);
  for (const id of [calf, mother]) await db.state_animais.put((await database!.query("select row_to_json(a) row from public.animais a where id=$1", [id])).rows[0].row);
  for (const id of [lotFrom, lotTo]) await db.state_lotes.put((await database!.query("select row_to_json(l) row from public.lotes l where id=$1", [id])).rows[0].row);
  await db.state_agenda_itens.put((await database!.query("select row_to_json(a) row from public.agenda_itens a where id=$1", [agenda])).rows[0].row);
  const context = { fazendaId: farm, userId: signed.data.user!.id, role: "owner" as const };
  const command = await registerCalfJourneyGesture({ fazendaId: farm, calfId: calf, agendaId: agenda, pesoKg: 38, occurrenceDate: "2026-05-08" }, () => context);
  const queued = (await db.queue_ops.where("client_tx_id").equals(command.txId).toArray())[0];
  expect(queued.table).toBe("calf_journey_v1");
  let loseAck = true; const requests: unknown[] = [];
  globalThis.fetch = async (resource, init) => {
    const response = await nativeFetch(resource, init);
    if (String(resource).endsWith("/sync-batch")) {
      requests.push(JSON.parse(String(init?.body)));
      if (loseAck) { loseAck = false; throw new TypeError("simulated lost ACK"); }
    }
    return response;
  };
  await processGesture((await db.queue_gestures.get(command.txId))!);
  expect((await database!.query("select count(*)::int n from public.eventos_pesagem where evento_id=$1", [command.eventId])).rows[0].n).toBe(1);
  expect(await db.queue_ops.get(queued.client_op_id)).toBeDefined();
  db.close(); await db.open();
  await db.queue_ops.update(queued.client_op_id, { next_attempt_at: undefined });
  await db.queue_gestures.update(command.txId, { next_attempt_at: undefined, status: "PENDING" });
  await processGesture((await db.queue_gestures.get(command.txId))!);
  expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
  expect(await db.queue_ops.get(queued.client_op_id)).toBeUndefined();
  expect((await db.queue_gestures.get(command.txId))?.status).toBe("DONE");
  expect((await db.event_eventos_pesagem.get(command.eventId))?.peso_kg).toBe(38);
  expect((await db.state_agenda_itens.get(agenda))?.source_evento_id).toBe(command.eventId);
  const weanAgenda = crypto.randomUUID();
  await database!.query("insert into public.agenda_itens(id,fazenda_id,dominio,tipo,data_prevista,animal_id,payload,source_evento_id,source_ref) values($1,$2,'nutricao','desmame','2026-11-27',$3,$4,$5,$6)", [weanAgenda, farm, calf, { journey: "cria", milestone_key: "desmame" }, birth, { journey: "cria", birth_event_id: birth }]);
  await db.state_agenda_itens.put((await database!.query("select row_to_json(a) row from public.agenda_itens a where id=$1", [weanAgenda])).rows[0].row);
  const wean = await registerCalfJourneyGesture({ fazendaId: farm, calfId: calf, agendaId: weanAgenda, destinationLoteId: lotTo, occurrenceDate: "2026-11-27" }, () => context);
  const weanOp = (await db.queue_ops.where("client_tx_id").equals(wean.txId).toArray())[0];
  expect((await database!.query("select count(*)::int n from public.eventos where id=$1", [wean.eventId])).rows[0].n).toBe(0);
  db.close(); await db.open();
  loseAck = true; requests.length = 0;
  await processGesture((await db.queue_gestures.get(wean.txId))!);
  expect((await database!.query("select count(*)::int n from public.eventos_nutricao where evento_id=$1", [wean.eventId])).rows[0].n).toBe(1);
  expect(await db.queue_ops.get(weanOp.client_op_id)).toBeDefined();
  db.close(); await db.open();
  await db.queue_ops.update(weanOp.client_op_id, { next_attempt_at: undefined });
  await db.queue_gestures.update(wean.txId, { next_attempt_at: undefined, status: "PENDING" });
  await processGesture((await db.queue_gestures.get(wean.txId))!);
  expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
  expect(await db.queue_ops.get(weanOp.client_op_id)).toBeUndefined();
  expect((await db.queue_gestures.get(wean.txId))?.status).toBe("DONE");
  expect((await db.state_animais.get(calf))?.lote_id).toBe(lotTo);
  expect((await db.event_eventos_nutricao.get(wean.eventId))?.quantidade_kg).toBeNull();
  expect(await db.sync_reconcile_obligations.count()).toBe(0);
  const newborn = crypto.randomUUID();
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,data_nascimento,mae_id,payload) values($1,$2,'J13 initial','F','ativo','2026-05-01',$3,$4)", [newborn, farm, mother, { generated_from: "evento_parto", birth_event_id: birth }]);
  const newbornRow = (await database!.query("select row_to_json(a) row from public.animais a where id=$1", [newborn])).rows[0].row;
  await db.state_animais.put(newbornRow);
  const chart = await registerPostPartumGesture({ fazendaId: farm, mother: { id: mother, identificacao: "J13 mother" }, calves: [newbornRow], birthEventId: birth,
    drafts: [{ calfId: newborn, identificacao: "J13 initial", nome: "", loteId: lotFrom, pesoKg: "33", weightOccurrenceDate: "2026-05-02", curaUmbigo: false }] }, () => context);
  const initial = (await db.queue_ops.where("client_tx_id").equals(chart.txId).toArray()).find(op => op.record?.command === "apply_calf_initial_weight")!;
  expect(initial).toBeDefined();
  for (let attempt = 0; attempt < 8 && (await db.queue_gestures.get(chart.txId))?.status === "PENDING"; attempt++) {
    await processGesture((await db.queue_gestures.get(chart.txId))!);
  }
  expect((await db.queue_gestures.get(chart.txId))?.status).toBe("DONE");
  expect(await db.queue_ops.where("client_tx_id").equals(chart.txId).count()).toBe(0);
  const initialServer = (await database!.query("select a.lote_id,a.payload->'neonatal_setup' as setup,d.peso_kg from public.animais a join public.eventos_pesagem d on d.evento_id=$2 where a.id=$1", [newborn, initial.record.event.id])).rows[0];
  expect(initialServer.lote_id).toBe(lotFrom);
  expect(Number(initialServer.peso_kg)).toBe(33);
  expect(initialServer.setup.initial_weight_event_id).toBe(initial.record.event.id);
  expect(await db.sync_reconcile_obligations.count()).toBe(0);
  for (const [milestone, day, weight] of [["pesagem_d90", "2026-07-30", 105], ["pesagem_pre_desmame", "2026-11-27", 185]] as const) {
    const followup = await registerCalfFollowupWeight({ fazendaId: farm, calfId: newborn, milestone, pesoKg: weight, occurrenceDate: day }, () => context);
    await processGesture((await db.queue_gestures.get(followup.txId))!);
    expect((await db.queue_gestures.get(followup.txId))?.status).toBe("DONE");
    const stored = (await database!.query("select e.payload,d.peso_kg from public.eventos e join public.eventos_pesagem d on d.evento_id=e.id where e.id=$1", [followup.eventId])).rows[0];
    expect(stored.payload).toMatchObject({ milestone_key: milestone, occurrence_date: day, occurrence_precision: "day" });
    expect(Number(stored.peso_kg)).toBe(weight);
  }
  await database!.query("insert into public.sanitario_sync_v2_gates(fazenda_id,enabled,minimum_contract_version,maximum_contract_version,foundation_state) values($1,true,3,3,'ready')", [farm]);
  localStorage.setItem("rebanhosync:sanitario-v2-push", "local");
  await db.local_ownership.update("local-session", { verified_farms: { [farm]: { role: "owner", verified_at: new Date().toISOString() } } });
  await db.sync_sanitario_v2_cutovers.put({ key: `${farm}:3`, fazenda_id: farm, contract_version: 3, status: "APPLIED", prepared_at: new Date().toISOString(), applied_at: new Date().toISOString(), updated_at: new Date().toISOString() } as never);
  await db.event_eventos.put((await database!.query("select row_to_json(e) row from public.eventos e where id=$1", [birth])).rows[0].row);
  await db.event_eventos_reproducao.put((await database!.query("select row_to_json(e) row from public.eventos_reproducao e where evento_id=$1", [birth])).rows[0].row);
  const neonatalDraft = buildCalfJourneyAgendaOps({ fazendaId: farm, calf: newbornRow, mother: { id: mother, identificacao: "J13 mother" } }).sanitarioAgendaV2[0];
  const planTx = await createGesture(farm, [], { sanitarioAgendaV2: [neonatalDraft], enqueueSanitarioAgendaV2: true });
  await processGesture((await db.queue_gestures.get(planTx))!);
  expect((await db.queue_gestures.get(planTx))?.status).toBe("DONE");
  const execution = await executeSanitaryAgendaV2({ fazendaId: farm, agendaId: neonatalDraft.agenda.id, clientOpId: crypto.randomUUID(),
    executedAt: "2026-05-02", occurrencePrecision: "day", registrationMode: "executed_fact", confirmation: { userConfirmedExecution: true } });
  const factual = (await db.queue_ops.toArray()).find(op => op.record?.payload?.event?.id === execution.eventId)!;
  expect(factual.record.payload.event.payload).toMatchObject({ sanitario_v3_progressive: true, occurrence_precision: "day" });
  await processGesture((await db.queue_gestures.get(factual.client_tx_id))!);
  const factualGesture = await db.queue_gestures.get(factual.client_tx_id);
  const factualPending = await db.queue_ops.get(factual.client_op_id);
  let databaseDiagnostic = "";
  if (factualGesture?.status !== "DONE") {
    const { fazenda_id: _f, client_id: _c, client_tx_id: _t, ...event } = factual.record.payload.event;
    const { fazenda_id: _df, client_id: _dc, client_tx_id: _dt, ...detail } = factual.record.payload.detail;
    const args = { actor_user_id: signed.data.user!.id, fazenda_id: farm, contract_version: 3,
      client_op_id: factual.client_op_id, domain_op_id: factual.domain_op_id, expected_revision: factual.record.expected_revision,
      event_payload: { ...event, client_id: factualGesture?.client_id, client_tx_id: factual.client_tx_id }, detail_payload: detail,
      event_animals: factual.record.payload.event_animals.map(({ id, animal_id }: { id: string; animal_id: string }) => ({ id, animal_id })) };
    await database!.query("begin");
    await database!.query("set local role service_role");
    try { await database!.query("select public.internal_sanitario_admit_v3($1,$2,'apply_factual_core',$3,false)", [signed.data.user!.id, farm, args]); }
    catch (error) { databaseDiagnostic = error instanceof Error ? error.message : String(error); }
    finally { await database!.query("rollback"); }
  }
  expect(factualGesture?.status, JSON.stringify({ lastError: factualGesture?.last_error, state: factualPending?.sync_state,
    blockedReason: factualPending?.blocked_reason, syncResult: factualGesture?.sync_result, databaseDiagnostic })).toBe("DONE");
  const remoteSanitary = (await database!.query("select e.payload,d.tipo from public.eventos e join public.eventos_sanitario d on d.evento_id=e.id where e.id=$1", [execution.eventId])).rows[0];
  expect(remoteSanitary?.payload).toMatchObject({ sanitario_v3_progressive: true, occurrence_precision: "day", occurrence_date: "2026-05-02" });
  const collaboration = { fazendaId: farm, agendaId: neonatalDraft.agenda.id, actorUserId: signed.data.user!.id,
    clientId: factualGesture!.client_id, projectRef: "local" };
  for (const [action, fields] of [["complete", {}], ["prepare_close", { not_executed: [] }]] as const) {
    const operationId = await manageSanitaryAgendaV3(collaboration, action, fields);
    await processGesture((await db.queue_gestures.get(operationId))!);
    expect((await db.queue_gestures.get(operationId))?.status).toBe("DONE");
  }
  const barrier = (await db.ops_sanitario_agenda_v2.get(neonatalDraft.agenda.id))?.closing_barrier;
  expect(barrier?.barrier_id).toBeTruthy();
  const closeId = await manageSanitaryAgendaV3(collaboration, "confirm_close", { barrier_id: barrier!.barrier_id });
  await processGesture((await db.queue_gestures.get(closeId))!);
  expect((await db.queue_gestures.get(closeId))?.status).toBe("DONE");
  const closure = (await database!.query("select status from public.sanitario_agenda_v2 where id=$1", [neonatalDraft.agenda.id])).rows[0];
  expect(closure.status).toBe("fechada");
  expect((await database!.query("select count(*)::int n from public.sanitario_agenda_resultados where agenda_id=$1", [neonatalDraft.agenda.id])).rows[0].n).toBe(1);
}, 120000);
