import { db } from "./db";
import { buildPastoOcupacaoOps } from "@/lib/pastos/pastoOcupacoes";
import type { Operation, OperationInput } from "./types";

export const isLotPastureOperation = (op: Operation) => op.table === "movement_lot_pasture_v1";

export async function prepareLotPastureIntent(farm: string, draft: OperationInput, tx: string, opId: string) {
  const fact = draft.record as Record<string, unknown>;
  if (typeof fact.event_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fact.event_id) || typeof fact.occurred_at !== "string" || !Number.isFinite(Date.parse(fact.occurred_at))) throw new Error("LOT_PASTURE_FACT_INVALID");
  const lotId = String(fact.lote_id);
  const destination = fact.to_pasto_id == null ? null : String(fact.to_pasto_id);
  const readSnapshot = async () => {
    const lot = await db.state_lotes.get(lotId);
    const pasture = destination ? await db.state_pastos.get(destination) : null;
    const occupations = await db.state_pasto_ocupacoes.where("[fazenda_id+lote_id]").equals([farm, lotId]).filter(row => row.status === "aberta" && !row.deleted_at).toArray();
    const animals = await db.state_animais.where("lote_id").equals(lotId).filter(row => row.fazenda_id === farm && row.status === "ativo" && !row.deleted_at).toArray();
    const event = await db.event_eventos.get(String(fact.event_id));
    const detail = await db.event_eventos_movimentacao.get(String(fact.event_id));
    const allOps = await db.queue_ops.toArray();
    const pending = allOps.filter(row => row.sync_state !== "REJECTED" && row.record?.fazenda_id === farm);
    const matches = await Promise.all(pending.map(async row => {
      if (isLotPastureOperation(row)) return row.record.lote_id === lotId;
      if (row.table === "lotes") return row.record.id === lotId;
      if (row.table === "eventos") return row.record.dominio === "movimentacao" && row.record.lote_id === lotId;
      if (row.table === "eventos_movimentacao") return row.record.from_lote_id === lotId || row.record.to_lote_id === lotId;
      if (row.table !== "pasto_ocupacoes") return false;
      const occupation = typeof row.record.id === "string" ? await db.state_pasto_ocupacoes.get(row.record.id) : undefined;
      return (row.record.lote_id ?? occupation?.lote_id) === lotId;
    }));
    const queue = pending.filter((_, index) => matches[index]);
    return { lot, pasture, occupations, animals, queue, event, detail };
  };
  const snapshot = await readSnapshot();
  const lot = snapshot.lot;
  if (snapshot.event || snapshot.detail) throw new Error("LOT_PASTURE_EVENT_ID_CONFLICT");
  if (!lot || lot.fazenda_id !== farm || lot.deleted_at || lot.status !== "ativo") throw new Error("LOT_PASTURE_LOT_INVALID");
  const version = (lot as typeof lot & { pasture_movement_version?: string | number }).pasture_movement_version;
  if (version == null || (typeof version === "number" && !Number.isSafeInteger(version)) || !/^(0|[1-9][0-9]*)$/.test(String(version))) throw new Error("LOT_PASTURE_SNAPSHOT_REQUIRED");
  if ((lot.pasto_id ?? null) !== (fact.from_pasto_id ?? null)) throw new Error("LOT_PASTURE_SNAPSHOT_CHANGED");
  if ((lot.pasto_id ?? null) === destination) throw new Error("LOT_PASTURE_DESTINATION_SAME");
  if (destination && (!snapshot.pasture || snapshot.pasture.fazenda_id !== farm || snapshot.pasture.deleted_at)) throw new Error("LOT_PASTURE_DESTINATION_INVALID");
  if (snapshot.queue.length || snapshot.occupations.length > 1 || (snapshot.occupations[0] && snapshot.occupations[0].pasto_id !== lot.pasto_id)) throw new Error("LOT_PASTURE_PENDING_OR_CONFLICT");
  const eventId = String(fact.event_id), occurredAt = String(fact.occurred_at);
  const command = { domain: "movement_lot_pasture_v1", command: "apply_lot_pasture", contract_version: 1, fazenda_id: farm, lote_id: lotId, from_pasto_id: lot.pasto_id ?? null, to_pasto_id: destination, expected_version: String(version), event_id: eventId, client_op_id: opId, client_tx_id: tx, occurred_at: occurredAt };
  const payload = { tipo_movimentacao: "lote_pasto" };
  const local: OperationInput[] = [
    { table: "eventos", action: "INSERT", record: { id: eventId, dominio: "movimentacao", occurred_at: occurredAt, lote_id: lotId, animal_id: null, observacoes: "Movimentacao de lote entre pastos", payload } },
    { table: "eventos_movimentacao", action: "INSERT", record: { evento_id: eventId, from_lote_id: lotId, to_lote_id: lotId, from_pasto_id: lot.pasto_id ?? null, to_pasto_id: destination, payload } },
    { table: "lotes", action: "UPDATE", record: { id: lotId, pasto_id: destination } },
    ...buildPastoOcupacaoOps({ ocupacaoAbertaAtual: snapshot.occupations[0] ?? null, lote: lot, toPastoId: destination, eventId, occurredAt, animaisCount: snapshot.animals.length }),
  ];
  for (const item of local) item.movement_group = opId;
  const prepared: Operation = { table: "movement_lot_pasture_v1", action: "INSERT", client_op_id: opId, client_tx_id: tx, record: command, sync_state: "PENDING", created_at: new Date().toISOString(), before_snapshot: { lot, occupation_ids: local.filter(op => op.table === "pasto_ocupacoes").map(op => op.record.id) } };
  const signature = JSON.stringify(snapshot);
  return { local, ids: local.map((_, i) => i === 0 ? opId : crypto.randomUUID()), prepared: [prepared], async verify() {
    if (JSON.stringify(await readSnapshot()) !== signature) throw new Error("LOT_PASTURE_LOCAL_SNAPSHOT_CHANGED");
  } };
}
