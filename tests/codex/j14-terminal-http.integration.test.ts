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
import { buildEventGesture } from "@/lib/events/buildEventGesture";
import { createGesture } from "@/lib/offline/ops";
import { confirmLegacyPatrimonialWithdrawal } from "@/lib/offline/withdrawalLegacyRecovery";
import { pullSanitarioAgendaV2 } from "@/lib/offline/pull";

const url = process.env.J14_TEST_DB_URL;
const database = url ? new pg.Client({ connectionString: url }) : null;
const nativeFetch = globalThis.fetch;
afterAll(async () => { globalThis.fetch = nativeFetch; await database?.end(); db.close(); vi.unstubAllGlobals(); });

it.skipIf(!url || process.env.J14_TEST_DISPOSABLE !== "1")("terminal gestures survive a lost ACK and IndexedDB restart against real Edge and PostgreSQL", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  vi.stubGlobal("crypto", webcrypto);
  await database!.connect();
  const signed = await supabase.auth.signUp({ email: `${crypto.randomUUID()}@example.test`, password: `${crypto.randomUUID()}Aa1!` });
  expect(signed.error).toBeNull();
  const farm = crypto.randomUUID(), dead = crypto.randomUUID(), removed = crypto.randomUUID(), peer = crypto.randomUUID(), sanitaryAgenda = crypto.randomUUID();
  const party = crypto.randomUUID(), society = crypto.randomUUID(), link = crypto.randomUUID(), event = crypto.randomUUID(), withdrawalAgenda = crypto.randomUUID();
  await database!.query("insert into public.fazendas(id,nome) values($1,'J14 disposable')", [farm]);
  await database!.query("insert into public.user_fazendas(user_id,fazenda_id,role,accepted_at) values($1,$2,'owner',now())", [signed.data.user!.id, farm]);
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$3,'death','F','ativo'),($2,$3,'withdrawal','F','ativo')", [dead, removed, farm]);
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'peer','F','ativo')", [peer, farm]);
  await database!.query("insert into public.sanitario_sync_v2_gates(fazenda_id,enabled,minimum_contract_version,maximum_contract_version,foundation_state) values($1,true,3,3,'ready')", [farm]);
  await database!.query("insert into public.contrapartes(id,fazenda_id,nome) values($1,$2,'J14')", [party, farm]);
  await database!.query("insert into public.sociedades_pecuarias(id,fazenda_id,contraparte_id,nome,data_inicio,percentual_fazenda,percentual_parceiro) values($1,$2,$3,'J14','2026-01-01',50,50)", [society, farm, party]);
  await database!.query("insert into public.sociedade_animais(id,fazenda_id,sociedade_id,animal_id,data_entrada) values($1,$2,$3,$4,'2026-01-01')", [link, farm, society, removed]);
  await database!.query("insert into public.agenda_itens(id,fazenda_id,animal_id,dominio,tipo,status,data_prevista) values($1,$2,$3,'ecc','ecc','agendado',current_date)", [withdrawalAgenda, farm, removed]);
  const agendaTx=crypto.randomUUID();
  const createAgenda={domain:"sanitario_v2",command:"create_agenda",contract_version:3,client_op_id:crypto.randomUUID(),client_tx_id:agendaTx,domain_op_id:crypto.randomUUID(),
    payload:{agenda:{id:sanitaryAgenda,dedup_key:sanitaryAgenda,janela_inicio:"2026-11-04",data_programada:"2026-11-04",acao_sanitaria:"vacinacao",client_recorded_at:"2026-11-04T12:00:00Z"},animal_ids:[removed,peer]}};
  const createResponse=await nativeFetch(`${process.env.VITE_SUPABASE_URL}/functions/v1/sync-batch`, { method:"POST", headers:{"Content-Type":"application/json",apikey:process.env.VITE_SUPABASE_PUBLISHABLE_KEY!,Authorization:`Bearer ${signed.data.session!.access_token}`}, body:JSON.stringify({client_id:"j14-agenda-client",fazenda_id:farm,client_tx_id:agendaTx,ops:[createAgenda]}) });
  const created=await createResponse.json();
  expect(created.results?.[0]?.status).toBe("APPLIED");
  await establishLocalOwnership(signed.data.session!); setActiveFarmId(farm);
  await pullSanitarioAgendaV2(farm);
  for (const id of [dead, removed]) await db.state_animais.put((await database!.query("select row_to_json(a) row from public.animais a where id=$1", [id])).rows[0].row);
  await db.state_sociedade_animais.put((await database!.query("select row_to_json(a) row from public.sociedade_animais a where id=$1", [link])).rows[0].row);
  await db.state_agenda_itens.put((await database!.query("select row_to_json(a) row from public.agenda_itens a where id=$1", [withdrawalAgenda])).rows[0].row);
  let loseAck = false;
  const requests: unknown[] = [];
  globalThis.fetch = async (resource, init) => {
    const response = await nativeFetch(resource, init);
    if (String(resource).endsWith("/sync-batch")) {
      requests.push(JSON.parse(String(init?.body)));
      if (loseAck) { loseAck = false; throw new TypeError("simulated lost ACK"); }
    }
    return response;
  };
  const death = buildEventGesture({ dominio: "obito", fazendaId: farm, animalId: dead, eventId: event, causa: "doenca" });
  const deathTx = await createGesture(farm, death.ops, { deathConsequences: { animalId: dead, eventId: event } });
  // An older installation may have recorded a task fact before learning about withdrawal.
  const lateFactId=crypto.randomUUID();
  const lateFact=buildEventGesture({dominio:"pesagem",fazendaId:farm,animalId:removed,eventId:lateFactId,sourceTaskId:withdrawalAgenda,pesoKg:321});
  const lateFactTx=await createGesture(farm,lateFact.ops);
  const staleAgendaId=crypto.randomUUID();
  const staleAgendaTx=await createGesture(farm,[{table:"agenda_itens",action:"INSERT",record:{id:staleAgendaId,fazenda_id:farm,animal_id:removed,dominio:"ecc",tipo:"ecc",status:"agendado",data_prevista:"2026-12-20"}}]);
  const withdrawalTx = await createGesture(farm, [
    { table: "sociedade_animais", action: "UPDATE", record: { id: link, status: "encerrado", data_saida: "2026-12-16", motivo_saida: "retirada_sociedade", payload: { tipo_acao: "retirada_sociedade", physicalRemoval: true } } },
    { table: "animais", action: "UPDATE", record: { id: removed, status: "retirado", data_saida: "2026-12-16", lote_id: null, payload: { sociedadeAnimalId: link, physicalRemoval: true } } },
  ]);
  for (const tx of [deathTx, withdrawalTx]) {
    requests.length = 0; loseAck = true;
    await processGesture((await db.queue_gestures.get(tx))!);
    expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBeGreaterThan(0);
    db.close(); await db.open();
    for (const op of await db.queue_ops.where("client_tx_id").equals(tx).toArray()) await db.queue_ops.update(op.client_op_id, { next_attempt_at: undefined });
    await db.queue_gestures.update(tx, { next_attempt_at: undefined, status: "PENDING" });
    await processGesture((await db.queue_gestures.get(tx))!);
    expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
    expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
    expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(0);
  }
  expect((await database!.query("select count(*)::int n from public.eventos where id=$1", [event])).rows[0].n).toBe(1);
  expect((await database!.query("select payload->>'causa' causa from public.eventos where id=$1", [event])).rows[0].causa).toBe("doenca");
  expect((await database!.query("select status from public.animais where id=$1", [dead])).rows[0].status).toBe("morto");
  expect((await database!.query("select status from public.animais where id=$1", [removed])).rows[0].status).toBe("retirado");
  expect((await database!.query("select status from public.sociedade_animais where id=$1", [link])).rows[0].status).toBe("encerrado");
  expect((await database!.query("select status from public.agenda_itens where id=$1", [withdrawalAgenda])).rows[0].status).toBe("cancelado");
  expect((await db.state_agenda_itens.get(withdrawalAgenda))?.status).toBe("cancelado");
  expect(await db.ops_sanitario_agenda_animais_v2.get([sanitaryAgenda,removed])).toMatchObject({planned_status:"nao_executado",not_executed_reason:`retirada:${link}`});
  expect(await db.ops_sanitario_agenda_animais_v2.get([sanitaryAgenda,peer])).toMatchObject({planned_status:"planejado"});
  await processGesture((await db.queue_gestures.get(lateFactTx))!);
  expect((await db.queue_gestures.get(lateFactTx))?.status).toBe("REJECTED");
  expect(await db.queue_ops.where("client_tx_id").equals(lateFactTx).count()).toBeGreaterThan(0);
  expect((await db.queue_ops.where("client_tx_id").equals(lateFactTx).toArray()).some(op=>op.record?.id===lateFactId)).toBe(true);
  expect((await database!.query("select count(*)::int n from public.eventos where id=$1", [lateFactId])).rows[0].n).toBe(0);
  await processGesture((await db.queue_gestures.get(staleAgendaTx))!);
  db.close(); await db.open();
  expect((await db.queue_gestures.get(staleAgendaTx))?.status).toBe("REJECTED");
  expect((await db.queue_ops.where("client_tx_id").equals(staleAgendaTx).toArray()).some(op=>op.record?.id===staleAgendaId)).toBe(true);
  expect((await database!.query("select count(*)::int n from public.agenda_itens where id=$1", [staleAgendaId])).rows[0].n).toBe(0);

  const stale = crypto.randomUUID(), staleLink = crypto.randomUUID();
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'stale','F','ativo')", [stale, farm]);
  await database!.query("insert into public.sociedade_animais(id,fazenda_id,sociedade_id,animal_id,data_entrada) values($1,$2,$3,$4,'2026-01-01')", [staleLink, farm, society, stale]);
  await db.state_animais.put((await database!.query("select row_to_json(a) row from public.animais a where id=$1", [stale])).rows[0].row);
  await db.state_sociedade_animais.put((await database!.query("select row_to_json(a) row from public.sociedade_animais a where id=$1", [staleLink])).rows[0].row);
  const staleTx = await createGesture(farm, [
    { table: "sociedade_animais", action: "UPDATE", record: { id: staleLink, status: "encerrado", data_saida: "2026-12-16", motivo_saida: "retirada_sociedade", payload: { physicalRemoval: true } } },
    { table: "animais", action: "UPDATE", record: { id: stale, status: "retirado", data_saida: "2026-12-16", lote_id: null, payload: { sociedadeAnimalId: staleLink, physicalRemoval: true } } },
  ]);
  await database!.query("update public.animais set observacoes='concurrent edit' where id=$1", [stale]);
  await processGesture((await db.queue_gestures.get(staleTx))!);
  expect((await db.queue_gestures.get(staleTx))?.status).toBe("REJECTED");
  expect((await db.state_animais.get(stale))?.status).toBe("ativo");
  expect((await db.state_sociedade_animais.get(staleLink))?.status).toBe("ativo");
  expect((await database!.query("select status from public.sociedade_animais where id=$1", [staleLink])).rows[0].status).toBe("ativo");

  const staleDeath = crypto.randomUUID(), staleDeathEvent = crypto.randomUUID(), remoteAgenda = crypto.randomUUID();
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'stale death','F','ativo')", [staleDeath, farm]);
  await db.state_animais.put((await database!.query("select row_to_json(a) row from public.animais a where id=$1", [staleDeath])).rows[0].row);
  const staleDeathGesture = buildEventGesture({ dominio: "obito", fazendaId: farm, animalId: staleDeath, eventId: staleDeathEvent, causa: "doenca" });
  const staleDeathTx = await createGesture(farm, staleDeathGesture.ops, { deathConsequences: { animalId: staleDeath, eventId: staleDeathEvent } });
  await database!.query("insert into public.agenda_itens(id,fazenda_id,animal_id,dominio,tipo,status,data_prevista) values($1,$2,$3,'ecc','ecc','agendado',current_date)", [remoteAgenda, farm, staleDeath]);
  await processGesture((await db.queue_gestures.get(staleDeathTx))!);
  expect((await db.queue_gestures.get(staleDeathTx))?.status).toBe("REJECTED");
  expect((await database!.query("select status from public.animais where id=$1", [staleDeath])).rows[0].status).toBe("ativo");
  expect((await database!.query("select count(*)::int n from public.eventos where id=$1", [staleDeathEvent])).rows[0].n).toBe(0);
  expect((await db.queue_ops.where("client_tx_id").equals(staleDeathTx).toArray()).every(op => op.sync_state === "REJECTED")).toBe(true);

  const legacy = crypto.randomUUID(), legacyLink = crypto.randomUUID();
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'legacy physical','F','ativo')", [legacy, farm]);
  await database!.query("insert into public.sociedade_animais(id,fazenda_id,sociedade_id,animal_id,data_entrada) values($1,$2,$3,$4,'2026-01-01')", [legacyLink, farm, society, legacy]);
  await db.state_animais.put((await database!.query("select row_to_json(a) row from public.animais a where id=$1", [legacy])).rows[0].row);
  await db.state_sociedade_animais.put((await database!.query("select row_to_json(a) row from public.sociedade_animais a where id=$1", [legacyLink])).rows[0].row);
  const legacyTx = await createGesture(farm, [
    { table: "sociedade_animais", action: "UPDATE", record: { id: legacyLink, status: "encerrado", data_saida: "2026-12-16", motivo_saida: "retirada_sociedade", payload: { tipo_acao: "retirada_sociedade" } } },
    { table: "animais", action: "UPDATE", record: { id: legacy, status: "retirado", data_saida: "2026-12-16", lote_id: null, payload: { sociedadeAnimalId: legacyLink, physicalRemoval: true } } },
  ]);
  const originalIds = (await db.queue_ops.where("client_tx_id").equals(legacyTx).toArray()).map(op => op.client_op_id).sort();
  db.close(); await db.open();
  await processGesture((await db.queue_gestures.get(legacyTx))!);
  const recovered = await db.queue_ops.where("client_tx_id").equals(legacyTx).toArray();
  expect(recovered.map(op => op.client_op_id).sort()).toEqual(originalIds);
  expect(recovered.find(op => op.table === "sociedade_animais")?.record.payload.physicalRemoval).toBe(true);
  await processGesture((await db.queue_gestures.get(legacyTx))!);
  expect((await db.queue_gestures.get(legacyTx))?.status).toBe("DONE");
  expect((await database!.query("select status from public.animais where id=$1", [legacy])).rows[0].status).toBe("retirado");
  expect((await database!.query("select status from public.sociedade_animais where id=$1", [legacyLink])).rows[0].status).toBe("encerrado");

  const changed = crypto.randomUUID(), changedLink = crypto.randomUUID();
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'legacy changed','F','ativo')", [changed, farm]);
  await database!.query("insert into public.sociedade_animais(id,fazenda_id,sociedade_id,animal_id,data_entrada) values($1,$2,$3,$4,'2026-01-01')", [changedLink, farm, society, changed]);
  await db.state_animais.put((await database!.query("select row_to_json(a) row from public.animais a where id=$1", [changed])).rows[0].row);
  await db.state_sociedade_animais.put((await database!.query("select row_to_json(a) row from public.sociedade_animais a where id=$1", [changedLink])).rows[0].row);
  const changedTx = await createGesture(farm, [
    { table: "sociedade_animais", action: "UPDATE", record: { id: changedLink, status: "encerrado", data_saida: "2026-12-16", motivo_saida: "retirada_sociedade", payload: { tipo_acao: "retirada_sociedade" } } },
    { table: "animais", action: "UPDATE", record: { id: changed, status: "retirado", data_saida: "2026-12-16", lote_id: null, payload: { sociedadeAnimalId: changedLink, physicalRemoval: true } } },
  ]);
  await database!.query("update public.sociedade_animais set observacoes='concurrent before recovery' where id=$1", [changedLink]);
  await processGesture((await db.queue_gestures.get(changedTx))!);
  expect((await db.queue_gestures.get(changedTx))?.last_error).toBe("WITHDRAWAL_LEGACY_REVIEW_REQUIRED");
  expect(await db.queue_ops.where("client_tx_id").equals(changedTx).count()).toBe(2);
  expect((await database!.query("select status from public.sociedade_animais where id=$1", [changedLink])).rows[0].status).toBe("ativo");

  const roleAnimal = crypto.randomUUID(), roleLink = crypto.randomUUID();
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'legacy permission','F','ativo')", [roleAnimal, farm]);
  await database!.query("insert into public.sociedade_animais(id,fazenda_id,sociedade_id,animal_id,data_entrada) values($1,$2,$3,$4,'2026-01-01')", [roleLink, farm, society, roleAnimal]);
  await db.state_animais.put((await database!.query("select row_to_json(a) row from public.animais a where id=$1", [roleAnimal])).rows[0].row);
  await db.state_sociedade_animais.put((await database!.query("select row_to_json(a) row from public.sociedade_animais a where id=$1", [roleLink])).rows[0].row);
  const roleTx = await createGesture(farm, [
    { table: "sociedade_animais", action: "UPDATE", record: { id: roleLink, status: "encerrado", data_saida: "2026-12-16", motivo_saida: "retirada_sociedade", payload: { tipo_acao: "retirada_sociedade" } } },
    { table: "animais", action: "UPDATE", record: { id: roleAnimal, status: "retirado", data_saida: "2026-12-16", lote_id: null, payload: { sociedadeAnimalId: roleLink, physicalRemoval: true } } },
  ]);
  await database!.query("update public.user_fazendas set role='cowboy' where user_id=$1 and fazenda_id=$2", [signed.data.user!.id, farm]);
  await processGesture((await db.queue_gestures.get(roleTx))!);
  expect((await db.queue_gestures.get(roleTx))?.last_error).toBe("WITHDRAWAL_LEGACY_REVIEW_REQUIRED");
  expect(await db.queue_ops.where("client_tx_id").equals(roleTx).count()).toBe(2);
  expect((await database!.query("select status from public.animais where id=$1", [roleAnimal])).rows[0].status).toBe("ativo");
  await database!.query("update public.user_fazendas set role='owner' where user_id=$1 and fazenda_id=$2", [signed.data.user!.id, farm]);
  await processGesture((await db.queue_gestures.get(roleTx))!);
  await database!.query("update public.user_fazendas set role='cowboy' where user_id=$1 and fazenda_id=$2", [signed.data.user!.id, farm]);
  await processGesture((await db.queue_gestures.get(roleTx))!);
  expect(await db.queue_ops.where("client_tx_id").equals(roleTx).count()).toBe(2);
  expect((await database!.query("select status from public.animais where id=$1", [roleAnimal])).rows[0].status).toBe("ativo");
  await database!.query("update public.user_fazendas set role='owner' where user_id=$1 and fazenda_id=$2", [signed.data.user!.id, farm]);
  for (const op of await db.queue_ops.where("client_tx_id").equals(roleTx).toArray()) await db.queue_ops.update(op.client_op_id, { next_attempt_at: undefined });
  await db.queue_gestures.update(roleTx, { status: "PENDING", next_attempt_at: undefined });
  await processGesture((await db.queue_gestures.get(roleTx))!);
  expect((await db.queue_gestures.get(roleTx))?.status).toBe("DONE");

  for (const conflict of [false, true]) {
    const animalId = crypto.randomUUID(), linkId = crypto.randomUUID();
    await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,$3,'F','ativo')", [animalId, farm, `legacy patrimonial ${conflict}`]);
    await database!.query("insert into public.sociedade_animais(id,fazenda_id,sociedade_id,animal_id,data_entrada) values($1,$2,$3,$4,'2026-01-01')", [linkId, farm, society, animalId]);
    await db.state_sociedade_animais.put((await database!.query("select row_to_json(a) row from public.sociedade_animais a where id=$1", [linkId])).rows[0].row);
    const tx = await createGesture(farm, [{ table: "sociedade_animais", action: "UPDATE", record: { id: linkId, status: "encerrado", data_saida: "2026-12-16", motivo_saida: "retirada_sociedade", payload: { tipo_acao: "retirada_sociedade" } } }]);
    await processGesture((await db.queue_gestures.get(tx))!);
    db.close(); await db.open();
    expect((await db.queue_gestures.get(tx))?.last_error).toBe("WITHDRAWAL_LEGACY_REVIEW_REQUIRED");
    await confirmLegacyPatrimonialWithdrawal(farm, tx);
    if (conflict) await database!.query("update public.sociedade_animais set observacoes='concurrent change' where id=$1", [linkId]);
    else { requests.length = 0; loseAck = true; }
    await processGesture((await db.queue_gestures.get(tx))!);
    if (conflict) {
      expect((await db.queue_gestures.get(tx))?.last_error).toBe("WITHDRAWAL_LEGACY_REVIEW_REQUIRED");
      expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(1);
      expect((await database!.query("select status from public.sociedade_animais where id=$1", [linkId])).rows[0].status).toBe("ativo");
      await expect(confirmLegacyPatrimonialWithdrawal(farm, tx)).rejects.toThrow("WITHDRAWAL_REVIEW_REMOTE_CHANGED");
      expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(1);
    } else {
      expect(await db.queue_ops.where("client_tx_id").equals(tx).count()).toBe(1);
      db.close(); await db.open();
      for (const op of await db.queue_ops.where("client_tx_id").equals(tx).toArray()) await db.queue_ops.update(op.client_op_id, { next_attempt_at: undefined });
      await db.queue_gestures.update(tx, { status: "PENDING", next_attempt_at: undefined });
      await processGesture((await db.queue_gestures.get(tx))!);
      expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
      expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
      expect((await database!.query("select status from public.sociedade_animais where id=$1", [linkId])).rows[0].status).toBe("encerrado");
      expect((await database!.query("select status from public.animais where id=$1", [animalId])).rows[0].status).toBe("ativo");
      expect((await db.state_sociedade_animais.get(linkId))?.payload).toMatchObject({ physicalRemoval: false });
      expect((await db.state_sociedade_animais.get(linkId))?.payload).not.toHaveProperty("legacyExpectedBefore");
    }
  }
  // A fresh fake IndexedDB represents a second installation and has its own cursor.
  await db.delete(); await db.open();
  await establishLocalOwnership(signed.data.session!); setActiveFarmId(farm);
  await pullSanitarioAgendaV2(farm);
  expect(await db.ops_sanitario_agenda_animais_v2.get([sanitaryAgenda,removed])).toMatchObject({planned_status:"nao_executado",not_executed_reason:`retirada:${link}`});
  expect(await db.ops_sanitario_agenda_animais_v2.get([sanitaryAgenda,peer])).toMatchObject({planned_status:"planejado"});
}, 120000);
