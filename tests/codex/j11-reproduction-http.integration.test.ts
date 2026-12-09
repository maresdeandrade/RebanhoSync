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
}, 120000);
