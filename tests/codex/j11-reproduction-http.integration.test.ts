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
import { registerReproductionGesture } from "@/lib/reproduction/register";
import { registerPostPartumGesture } from "@/lib/reproduction/registerPostPartum";
import { createGesture, retryRejectedOperation } from "@/lib/offline/ops";

const dbUrl = process.env.J11_TEST_DB_URL;
const database = dbUrl ? new pg.Client({ connectionString: dbUrl }) : null;
const nativeFetch = globalThis.fetch;
afterAll(async () => { globalThis.fetch = nativeFetch; await database?.end(); db.close(); vi.unstubAllGlobals(); });

it.skipIf(!dbUrl || process.env.J11_TEST_DISPOSABLE !== "1")("Dexie → authenticated Edge → RPC → replay → reconciliation", async () => {
  expect(new URL(dbUrl!).hostname).toBe("127.0.0.1");
  vi.stubGlobal("crypto", webcrypto);
  await database!.connect();
  const email = `${crypto.randomUUID()}@example.test`, password = `${crypto.randomUUID()}Aa1!`;
  const signed = await supabase.auth.signUp({ email, password });
  expect(signed.error).toBeNull(); expect(signed.data.session).toBeTruthy();
  const farm = crypto.randomUUID(), animal = crypto.randomUUID(), positiveCow = crypto.randomUUID(), bull = crypto.randomUUID(), event = crypto.randomUUID();
  await database!.query("insert into public.fazendas(id,nome) values($1,'J11 integrated fixture')", [farm]);
  await database!.query("insert into public.user_fazendas(user_id,fazenda_id,role,accepted_at) values($1,$2,'owner',now())", [signed.data.user!.id,farm]);
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status,habilitado_monta) values($1,$3,'cow','F','ativo',false),($2,$3,'bull','M','ativo',true)", [animal,bull,farm]);
  await database!.query("insert into public.animais(id,fazenda_id,identificacao,sexo,status) values($1,$2,'positive cow','F','ativo')", [positiveCow,farm]);
  await establishLocalOwnership(signed.data.session!); setActiveFarmId(farm);
  const localAnimal = (await database!.query("select row_to_json(a) as animal from public.animais a where id=$1",[animal])).rows[0].animal;
  await db.state_animais.put(localAnimal);
  const { txId: tx } = await registerReproductionGesture({ fazendaId:farm, animalId:animal, eventId:event,
    data:{tipo:"IA",machoId:bull,dataOcorrencia:"2026-02-01"} });
  const op = (await db.queue_ops.where("client_tx_id").equals(tx).toArray())[0];
  let loseAck = true; const requests: unknown[] = [];
  globalThis.fetch = async (resource, init) => {
    const response = await nativeFetch(resource, init);
    if (String(resource).endsWith("/sync-batch")) {
      requests.push(JSON.parse(String(init?.body)));
      if (loseAck) { loseAck = false; throw new TypeError("simulated lost ACK"); }
    }
    return response;
  };
  await processGesture((await db.queue_gestures.get(tx))!);
  expect((await database!.query("select count(*)::int as n from public.eventos where id=$1", [event])).rows[0].n).toBe(1);
  expect(await db.queue_ops.get(op.client_op_id)).toBeDefined();
  db.close(); await db.open();
  await db.queue_ops.update(op.client_op_id,{next_attempt_at:undefined});
  await db.queue_gestures.update(tx,{next_attempt_at:undefined,status:"PENDING"});
  await processGesture((await db.queue_gestures.get(tx))!);
  expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
  expect(await db.queue_ops.get(op.client_op_id)).toBeUndefined();
  expect((await db.queue_gestures.get(tx))?.status).toBe("DONE");
  expect((await db.event_eventos.get(event))?.id).toBe(event);
  expect((await db.event_eventos_reproducao.get(event))?.evento_id).toBe(event);
  const diagnosis = crypto.randomUUID();
  const { txId: diagnosisTx } = await registerReproductionGesture({ fazendaId:farm, animalId:animal, eventId:diagnosis,
    data:{tipo:"diagnostico",resultadoDiagnostico:"negativo",episodeEventoId:event,episodeLinkMethod:"manual",dataOcorrencia:"2026-03-01"} });
  await processGesture((await db.queue_gestures.get(diagnosisTx))!);
  if ((await db.queue_gestures.get(diagnosisTx))?.status !== "DONE") await processGesture((await db.queue_gestures.get(diagnosisTx))!);
  expect((await db.queue_gestures.get(diagnosisTx))?.status).toBe("DONE");
  expect((await database!.query("select payload->>'resultado' as result from public.eventos_reproducao where evento_id=$1",[diagnosis])).rows[0].result).toBe("negativo");
  const positiveAnimal = (await database!.query("select row_to_json(a) as animal from public.animais a where id=$1",[positiveCow])).rows[0].animal;
  await db.state_animais.put(positiveAnimal);
  const service = crypto.randomUUID(), positiveDiagnosis = crypto.randomUUID();
  const serviceGesture = await registerReproductionGesture({ fazendaId:farm, animalId:positiveCow, eventId:service,
    data:{tipo:"cobertura",machoId:bull,dataOcorrencia:"2026-02-02"} });
  await processGesture((await db.queue_gestures.get(serviceGesture.txId))!);
  expect((await db.queue_gestures.get(serviceGesture.txId))?.status).toBe("DONE");
  const positiveGesture = await registerReproductionGesture({ fazendaId:farm, animalId:positiveCow, eventId:positiveDiagnosis,
    data:{tipo:"diagnostico",resultadoDiagnostico:"positivo",episodeEventoId:service,episodeLinkMethod:"manual",dataOcorrencia:"2026-03-02"} });
  await processGesture((await db.queue_gestures.get(positiveGesture.txId))!);
  if ((await db.queue_gestures.get(positiveGesture.txId))?.status !== "DONE") await processGesture((await db.queue_gestures.get(positiveGesture.txId))!);
  expect((await db.queue_gestures.get(positiveGesture.txId))?.status).toBe("DONE");
  expect((await database!.query("select payload->>'resultado' as result from public.eventos_reproducao where evento_id=$1",[positiveDiagnosis])).rows[0].result).toBe("positivo");
  const birthEvent = crypto.randomUUID(), calf = crypto.randomUUID();
  const birth = await registerReproductionGesture({ fazendaId:farm, animalId:positiveCow, eventId:birthEvent,
    data:{tipo:"parto",dataParto:"2026-11-12",dataOcorrencia:"2026-11-12",numeroCrias:1,episodeEventoId:service,episodeLinkMethod:"manual",
      crias:[{localId:calf,identificacao:`C-${calf}`,sexo:"F",resultado:"vivo"}]} });
  const birthOp = (await db.queue_ops.where("client_tx_id").equals(birth.txId).toArray()).find(row => row.table === "reproduction_v1")!;
  expect(birthOp.record.calves).toHaveLength(1);
  loseAck = true; requests.length = 0;
  await processGesture((await db.queue_gestures.get(birth.txId))!);
  expect((await database!.query("select count(*)::int n from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id join public.animais a on a.payload->>'birth_event_id'=e.id::text where e.id=$1 and a.id=$2",[birthEvent,calf])).rows[0].n).toBe(1);
  const projection = (await db.queue_ops.where("client_tx_id").equals(birth.txId).toArray()).find(row => row.reproduction_projection_event_id === birthEvent)!;
  expect(projection).toBeDefined();
  await database!.query("update public.animais set payload=coalesce(payload,'{}'::jsonb) || jsonb_build_object('remote_note','informação concorrente') where id=$1", [positiveCow]);
  expect(Number((await database!.query("select revision from public.animais where id=$1", [positiveCow])).rows[0].revision)).toBe(projection.expected_revision! + 1);
  const laterService = crypto.randomUUID(), laterTx = crypto.randomUUID();
  const remoteService = await supabase.functions.invoke("sync-batch", { body: { client_id:"other-device", fazenda_id:farm, client_tx_id:laterTx, ops:[{
    domain:"reproduction_v1", command:"apply_reproduction", contract_version:1, fazenda_id:farm, client_tx_id:laterTx, client_op_id:crypto.randomUUID(),
    event:{id:laterService,animal_id:positiveCow,occurred_at:"2026-11-20T15:00:00.000Z",payload:{occurrence_precision:"day",occurrence_date:"2026-11-20"}},
    detail:{tipo:"IA",macho_id:bull,payload:{schema_version:1}},
  }] } });
  expect(remoteService.error).toBeNull(); expect(remoteService.data.results[0].status).toBe("APPLIED");
  requests.pop();
  const later = await createGesture(farm, [{ table: "animais", action: "UPDATE", record: { id: calf, nome: "Nome informado depois" } }]);
  db.close(); await db.open();
  await db.queue_ops.update(birthOp.client_op_id,{next_attempt_at:undefined});
  await db.queue_gestures.update(birth.txId,{next_attempt_at:undefined,status:"PENDING"});
  await processGesture((await db.queue_gestures.get(birth.txId))!);
  expect(requests[1]).toEqual(requests[0]);
  if ((await db.queue_gestures.get(birth.txId))?.status !== "DONE") await processGesture((await db.queue_gestures.get(birth.txId))!);
  expect((await db.queue_ops.get(projection.client_op_id))?.blocked_reason).toBe("STATE_REVISION_CONFLICT");
  const rejection = (await db.queue_rejections.toArray()).find(row => row.client_op_id === projection.client_op_id)!;
  expect(rejection).toBeDefined();
  await retryRejectedOperation(rejection);
  await processGesture((await db.queue_gestures.get(birth.txId))!);
  expect((await db.queue_ops.get(projection.client_op_id))?.blocked_reason).toBe("REPRODUCTION_PROJECTION_STALE");
  const staleRejection = (await db.queue_rejections.toArray()).find(row => row.client_op_id === projection.client_op_id && row.reason_code === "REPRODUCTION_PROJECTION_STALE")!;
  await retryRejectedOperation(staleRejection);
  loseAck = true;
  await processGesture((await db.queue_gestures.get(birth.txId))!);
  await db.queue_ops.update(projection.client_op_id,{next_attempt_at:undefined});
  await db.queue_gestures.update(birth.txId,{next_attempt_at:undefined,status:"PENDING"});
  await processGesture((await db.queue_gestures.get(birth.txId))!);
  expect((await db.queue_gestures.get(birth.txId))?.status).toBe("DONE");
  expect((await db.state_animais.get(calf))?.nome).toBe("Nome informado depois");
  expect((await db.queue_ops.where("client_tx_id").equals(later).count())).toBe(1);
  expect((await database!.query("select count(*)::int n from public.animais where id=$1 and mae_id=$2 and pai_id is null",[calf,positiveCow])).rows[0].n).toBe(1);
  const remoteMother = (await database!.query("select payload from public.animais where id=$1", [positiveCow])).rows[0].payload;
  expect(remoteMother).toMatchObject({ remote_note: "informação concorrente", taxonomy_facts: { data_ultimo_parto: "2026-11-12" } });
  expect(remoteMother.taxonomy_facts).not.toHaveProperty("prenhez_confirmada");
  // The farm and gate below exist only in this disposable integration stack.
  // Confirm that intentions created while the gate was off can later cross the
  // existing V3 boundary after the birth receipt has been observed.
  expect((await db.ops_sanitario_agenda_v2.toArray()).filter(row => typeof row.metadata.birth_pending_snapshot_v1 === "string")).toHaveLength(3);
  await database!.query("insert into public.sanitario_sync_v2_gates(fazenda_id,enabled,minimum_contract_version,maximum_contract_version,foundation_state) values($1,true,3,3,'ready')", [farm]);
  localStorage.setItem("rebanhosync:sanitario-v2-push", "local");
  const now = new Date().toISOString();
  await db.sync_sanitario_v2_cutovers.put({ key:`${farm}:3`,fazenda_id:farm,contract_version:3,status:"APPLIED",prepared_at:now,applying_at:null,applied_at:now,failed_at:null,last_error:null,updated_at:now });
  const mother = (await db.state_animais.get(positiveCow))!, newborn = (await db.state_animais.get(calf))!;
  const context = { fazendaId:farm,userId:signed.data.user!.id,role:"owner" as const };
  await registerPostPartumGesture({ fazendaId:farm,mother,calves:[newborn],birthEventId:birthEvent,occurredAt:now,
    drafts:[{calfId:calf,identificacao:newborn.identificacao,nome:newborn.nome ?? "",loteId:newborn.lote_id,pesoKg:"",curaUmbigo:false}] }, () => context);
  const promoted = (await db.queue_ops.toArray()).filter(item => item.table === "sanitario_v2" && item.record.payload?.agenda?.metadata?.birth_event_id === birthEvent);
  expect(promoted).toHaveLength(4);
  for (const txId of new Set(promoted.map(item => item.client_tx_id))) await processGesture((await db.queue_gestures.get(txId))!);
  expect((await database!.query("select count(*)::int n from public.sanitario_agenda_v2 where fazenda_id=$1 and metadata->>'birth_event_id'=$2",[farm,birthEvent])).rows[0].n).toBe(4);
}, 120000);
