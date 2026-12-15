import { db, LOCAL_OWNERSHIP_KEY } from "@/lib/offline/db";
import { getCurrentLocalReadOwnership } from "@/lib/offline/localReadBoundary";
import { createGesture } from "@/lib/offline/ops";
import { buildCalfInitialWeightCommandOperation } from "@/lib/offline/calfJourneyCommand";
import { getLocalStoreName } from "@/lib/offline/tableMap";
import { SANITARIO_V2_CONTRACT_VERSION, buildCreateAgendaOperation, validateSanitarioV2Enqueue, writeSanitarioV2Queue } from "@/lib/offline/sanitarioV2Cutover";
import type {
  FarmRoleEnum,
  Operation,
  SanitarioAgendaCreateDraftV2,
} from "@/lib/offline/types";
import { readSanitaryPlanningSyncContextV2 } from "@/lib/sanitario/agenda/sanitaryPlanningSyncV2";
import { deterministicUuidFromText } from "./deterministicUuid";
import { getAnimalPayloadRecord, getBirthEventId, getNeonatalSetup } from "./neonatal";
import { buildPostPartumOps, type BuildPostPartumOpsInput } from "./postPartum";

export type PostPartumContext = {
  fazendaId: string | null;
  userId: string | null;
  role: FarmRoleEnum | null;
};
type SanitaryUnavailableReason =
  | "gate_off"
  | "planning_forbidden"
  | "cutover_unavailable"
  | "legacy_identity";

function assertContext(
  expected: PostPartumContext,
  current: PostPartumContext,
  farm: string,
) {
  if (
    !expected.userId ||
    expected.fazendaId !== farm ||
    current.userId !== expected.userId ||
    current.fazendaId !== farm ||
    current.role !== expected.role
  )
    throw new Error("POSTPARTUM_CONTEXT_CHANGED");
}

function queuedAgenda(op: Operation) {
  if (op.table === "agenda_itens") return op.record;
  if (
    op.record.domain === "sanitario_v2" &&
    op.record.command === "create_agenda"
  )
    return op.record.payload?.agenda;
  return null;
}

async function assertPostPartumLocalOwner(userId: string | null) {
  if ((await db.local_ownership.get(LOCAL_OWNERSHIP_KEY))?.owner_user_id !== userId)
    throw new Error("POSTPARTUM_CONTEXT_CHANGED");
}

/** Each first weight gets its own factual command, inside the existing outer Dexie transaction. */
async function bundleInitialWeights(farm: string, txId: string) {
  const operations = await db.queue_ops.where("client_tx_id").equals(txId).sortBy("op_order");
  const events = operations.filter(op => op.table === "eventos" && op.action === "INSERT" &&
    op.record?.dominio === "pesagem" && op.record?.payload?.fase === "neonatal");
  for (const event of events) {
    const details = operations.filter(op => op.table === "eventos_pesagem" && op.action === "INSERT" && op.record?.evento_id === event.record.id);
    if (details.length !== 1) throw new Error("CALF_INITIAL_WEIGHT_EFFECT_SET_INVALID");
    const detail = details[0], command = buildCalfInitialWeightCommandOperation([event, detail], farm);
    const calf = await db.state_animais.get(String(event.record.animal_id));
    if (!calf || calf.fazenda_id !== farm || calf.deleted_at || getBirthEventId(calf.payload) !== event.record.payload.birth_event_id)
      throw new Error("CALF_INITIAL_WEIGHT_SCOPE_INVALID");
    const setup = getNeonatalSetup(calf.payload) ?? {};
    if (setup.initial_weight_kg != null || setup.initial_weight_recorded_at) throw new Error("CALF_INITIAL_WEIGHT_ALREADY_RECORDED");
    const updated = { ...calf, payload: { ...getAnimalPayloadRecord(calf.payload), neonatal_setup: { ...setup,
      initial_weight_kg: detail.record.peso_kg, initial_weight_recorded_at: event.record.client_recorded_at,
      initial_weight_event_id: event.record.id } } };
    await db.state_animais.put(updated);
    const localEvent = await db.event_eventos.get(String(event.record.id));
    const localDetail = await db.event_eventos_pesagem.get(String(event.record.id));
    if (!localEvent || !localDetail) throw new Error("CALF_INITIAL_WEIGHT_EFFECT_MISSING");
    command.op_order = event.op_order;
    command.calf_journey_local_snapshot = { event: localEvent, detail: localDetail, animal: updated,
      agenda: null, movement_event: null, movement_detail: null };
    await db.queue_ops.bulkDelete([event.client_op_id, detail.client_op_id]);
    await db.queue_ops.add(command);
  }
}

async function restoreLocalInitialWeights(calves: Awaited<ReturnType<typeof readPostPartumAnimals>>["calves"]) {
  for (const before of calves) {
    if (!before) continue;
    const setup = getNeonatalSetup(before.payload);
    if (!setup || (setup.initial_weight_kg == null && !setup.initial_weight_recorded_at && !setup.initial_weight_event_id)) continue;
    const current = await db.state_animais.get(before.id);
    if (!current || current.fazenda_id !== before.fazenda_id) throw new Error("CALF_INITIAL_WEIGHT_SCOPE_INVALID");
    const currentSetup = getNeonatalSetup(current.payload) ?? {};
    await db.state_animais.put({ ...current, payload: { ...getAnimalPayloadRecord(current.payload), neonatal_setup: { ...currentSetup,
      ...(setup.initial_weight_kg !== undefined ? { initial_weight_kg: setup.initial_weight_kg } : {}),
      ...(setup.initial_weight_recorded_at !== undefined ? { initial_weight_recorded_at: setup.initial_weight_recorded_at } : {}),
      ...(setup.initial_weight_event_id !== undefined ? { initial_weight_event_id: setup.initial_weight_event_id } : {}) } } });
  }
}

async function readPostPartumAnimals(input: BuildPostPartumOpsInput) {
  const mother = await db.state_animais.get(input.mother.id);
  const calves = await db.state_animais.bulkGet(input.calves.map(calf => calf.id));
  if (!mother || mother.fazenda_id !== input.fazendaId || mother.deleted_at ||
    calves.some(calf => !calf || calf.fazenda_id !== input.fazendaId || calf.mae_id !== mother.id || calf.deleted_at))
    throw new Error("POSTPARTUM_ANIMAL_SCOPE_MISMATCH");
  const calfIds = new Set(calves.map(calf => calf!.id));
  if (input.drafts.some(draft => !calfIds.has(draft.calfId)))
    throw new Error("POSTPARTUM_ANIMAL_SCOPE_MISMATCH");
  if (input.birthEventId && calves.some(calf => getBirthEventId(calf!.payload) !== input.birthEventId))
    throw new Error("POSTPARTUM_BIRTH_LINK_MISMATCH");
  return { mother, calves };
}

async function sanitaryUnavailableReason(
  role: FarmRoleEnum | null,
  sync: ReturnType<typeof readSanitaryPlanningSyncContextV2>,
  farmId: string,
  drafts: SanitarioAgendaCreateDraftV2[],
): Promise<SanitaryUnavailableReason | undefined> {
  let reason: SanitaryUnavailableReason | undefined;
  if (role !== "owner" && role !== "manager") reason = "planning_forbidden";
  else if (!sync) reason = "gate_off";
  else if ((await db.sync_sanitario_v2_cutovers.get(`${farmId}:${SANITARIO_V2_CONTRACT_VERSION}`))?.status !== "APPLIED") reason = "cutover_unavailable";
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!reason && drafts.some(draft => !uuid.test(draft.animal_id))) reason = "legacy_identity";
  return reason;
}

function assertPostPartumPlanningContext(drafts: SanitarioAgendaCreateDraftV2[], sync: ReturnType<typeof readSanitaryPlanningSyncContextV2>) {
  if (drafts.length && readSanitaryPlanningSyncContextV2()?.projectRef !== sync?.projectRef)
    throw new Error("POSTPARTUM_PLANNING_CONTEXT_CHANGED");
}

async function promoteBirthIntentions(input: BuildPostPartumOpsInput, context: PostPartumContext) {
  const sync = readSanitaryPlanningSyncContextV2();
  if (await sanitaryUnavailableReason(context.role, sync, input.fazendaId, [])) return 0;
  if (!sync) return 0;
  const calfIds = new Set(input.calves.map(calf => calf.id));
  const rows = await db.ops_sanitario_agenda_v2.where("fazenda_id").equals(input.fazendaId).toArray();
  const participants = await db.ops_sanitario_agenda_animais_v2.where("fazenda_id").equals(input.fazendaId).toArray();
  let count = 0;
  for (const row of rows) {
    const snapshot = row.metadata.birth_pending_snapshot_v1;
    const birthId = row.metadata.birth_event_id;
    if (typeof snapshot !== "string" || typeof birthId !== "string" || !row.client_tx_id) continue;
    if (input.birthEventId && input.birthEventId !== birthId) continue;
    const animals = participants.filter(animal => animal.agenda_id === row.id);
    if (animals.length !== 1 || !calfIds.has(animals[0].animal_id)) continue;
    const calf = await db.state_animais.get(animals[0].animal_id);
    if (!calf || calf.fazenda_id !== input.fazendaId || calf.mae_id !== input.mother.id || calf.deleted_at || getBirthEventId(calf.payload) !== birthId) continue;
    const birthGesture = await db.queue_gestures.get(row.client_tx_id);
    const receipt = birthGesture?.operation_results?.find(result => result.matched && result.status === "APPLIED" && result.operation_identity?.event_id === birthId && result.operation_identity.fazenda_id === input.fazendaId && result.operation_identity.client_tx_id === row.client_tx_id && result.operation_identity.client_op_id === result.op_id && result.canonical_result?.status === "APPLIED" && result.canonical_result.fazenda_id === input.fazendaId && result.canonical_result.event_id === birthId && result.canonical_result.client_tx_id === row.client_tx_id && result.canonical_result.client_op_id === result.op_id);
    if (!receipt || birthGesture?.fazenda_id !== input.fazendaId) continue;
    const { birth_pending_snapshot_v1: _snapshot, ...metadata } = row.metadata;
    const clean = { ...row, metadata };
    if (JSON.stringify([clean, animals[0]]) !== snapshot || row.revision !== 0 || row.deleted_at || row.execution_evento_id) continue;
    const txId = deterministicUuidFromText(JSON.stringify(["birth-agenda-promotion-v1", input.fazendaId, row.id]));
    const envelope = buildCreateAgendaOperation({ clientTxId: txId, clientOpId: row.client_op_id, domainOpId: row.domain_op_id! }, clean, [animals[0].animal_id]);
    await validateSanitarioV2Enqueue({ fazendaId: input.fazendaId, projectRef: sync.projectRef, operations: [envelope] });
    await writeSanitarioV2Queue({ fazendaId: input.fazendaId, clientId: row.client_id, operations: [envelope] });
    await db.ops_sanitario_agenda_v2.update(row.id, { metadata });
    count++;
  }
  if (count && readSanitaryPlanningSyncContextV2()?.projectRef !== sync.projectRef) throw new Error("POSTPARTUM_PLANNING_CONTEXT_CHANGED");
  return count;
}

/** Domain-scoped transaction; no change to the generic writer or old envelopes. */
export async function registerPostPartumGesture(
  input: BuildPostPartumOpsInput,
  readContext: () => PostPartumContext,
) {
  const context = { ...readContext() };
  assertContext(context, readContext(), input.fazendaId);
  // Auth can refresh: it must finish before opening the IndexedDB transaction.
  const ownership = await getCurrentLocalReadOwnership();
  if (
    ownership.status !== "OWNED" ||
    ownership.currentUserId !== context.userId
  )
    throw new Error("POSTPARTUM_CONTEXT_CHANGED");
  assertContext(context, readContext(), input.fazendaId);
  const occurredAt = input.occurredAt ?? new Date().toISOString();
  const txId = deterministicUuidFromText(
    JSON.stringify([
      "postpartum-v1",
      input.fazendaId,
      context.userId,
      input.mother.id,
      occurredAt,
      input.weightUnit ?? "kg",
      input.birthEventId ?? null,
      [...input.drafts]
        .sort((a, b) => a.calfId.localeCompare(b.calfId))
        .map((draft) => [
          draft.calfId,
          draft.identificacao,
          draft.nome,
          draft.loteId,
          draft.pesoKg,
          draft.weightOccurrenceDate ?? null,
          draft.lotOccurrenceDate ?? null,
          draft.curaUmbigo,
        ]),
    ]),
  );
  // The reread can introduce factual writes absent from the screen snapshot.
  // Declare every possible domain store before opening the transaction.
  const stores = [
    ...[
      "animais",
      "lotes",
      "agenda_itens",
      "eventos",
      "eventos_pesagem",
      "eventos_sanitario",
      "eventos_movimentacao",
    ].map((table) => db.table(getLocalStoreName(table))),
    db.queue_ops,
    db.queue_gestures,
    db.local_ownership,
    db.ops_sanitario_agenda_v2,
    db.ops_sanitario_agenda_animais_v2,
    db.sync_sanitario_v2_cutovers,
  ];
  return db.transaction("rw", stores, async () => {
    assertContext(context, readContext(), input.fazendaId);
    await assertPostPartumLocalOwner(context.userId);
    await readPostPartumAnimals(input);
    const promoted = await promoteBirthIntentions(input, context);
    assertContext(context, readContext(), input.fazendaId);
    const previous = await db.queue_gestures.get(txId);
    if (previous) {
      if (previous.fazenda_id !== input.fazendaId)
        throw new Error("POSTPARTUM_CONTEXT_CHANGED");
      return {
        txId,
        replayed: true,
        weighedCount: 0,
        umbigoCount: 0,
        agendaCount: 0,
        sanitary: {
          created: promoted,
          unavailable: 0,
          reason: undefined as SanitaryUnavailableReason | undefined,
        },
      };
    }
    const { mother, calves } = await readPostPartumAnimals(input);
    const legacy = await db.state_agenda_itens
      .where("fazenda_id")
      .equals(input.fazendaId)
      .toArray();
    const existingV2 = await db.ops_sanitario_agenda_v2
      .where("fazenda_id")
      .equals(input.fazendaId)
      .toArray();
    const gestures = new Map(
      (await db.queue_gestures.toArray()).map((gesture) => [
        gesture.client_tx_id,
        gesture.fazenda_id,
      ]),
    );
    const pending = (await db.queue_ops.toArray()).filter(
      (op) =>
        (op.record.fazenda_id ?? gestures.get(op.client_tx_id)) ===
        input.fazendaId,
    );
    const pendingAgendas = pending.map(queuedAgenda).filter(Boolean);
    const blockedKeys = new Set([
      ...existingV2.map((row) => row.dedup_key),
      ...pendingAgendas.map((row) => row.dedup_key),
    ]);
    // A persisted or queued twice-daily cycle needs explicit reconciliation.
    // Do not add a second daily cycle or reinterpret its terminal/tombstoned slots.
    const oldUmbigoCycles = new Set(
      [...blockedKeys].flatMap((key) => {
        const match = typeof key === "string"
          ? /^(calf_journey:.+:cura_umbigo):d\d+:(?:manha|tarde)$/.exec(key)
          : null;
        return match ? [match[1]] : [];
      }),
    );
    const blockedIds = new Set([
      ...existingV2.map((row) => row.id),
      ...pendingAgendas.map((row) => row.id),
      ...pending.map(
        (op) =>
          op.record.payload?.agenda_id ?? op.record.payload?.closure?.agenda_id,
      ),
    ]);
    const built = buildPostPartumOps({
      ...input,
      occurredAt,
      deferInitialWeightProjection: true,
      mother,
      calves: calves.filter((calf) => !!calf),
      existingAgendaItems: legacy,
    });
    // Old standalone facts have no safe automatic mapping to a daily V2 intention.
    // Preserve them and do not manufacture a second cycle from a chart reopen.
    const oldUmbigoFacts = [...await db.event_eventos.where("fazenda_id").equals(input.fazendaId)
      .filter(event => !event.deleted_at && event.dominio === "sanitario" &&
        !event.source_sanitario_agenda_v2_id && event.payload.procedimento === "cura_umbigo")
      .toArray(), ...pending.filter(op => op.table === "eventos" && op.record.dominio === "sanitario" &&
        !op.record.deleted_at && !op.record.source_sanitario_agenda_v2_id && op.record.payload?.procedimento === "cura_umbigo")
        .map(op => op.record)];
    // Preserve terminal states, tombstones and old queue entries. No backfill/translation.
    const drafts = built.sanitarioAgendaV2.filter(
      (draft) =>
        !blockedIds.has(draft.agenda.id) &&
        !blockedKeys.has(draft.agenda.dedup_key) &&
        !oldUmbigoCycles.has(
          draft.agenda.dedup_key?.replace(/:d\d+:diario$/, "") ?? "",
        ) &&
        !(draft.agenda.acao_sanitaria === "cura_umbigo" && oldUmbigoFacts.some(event =>
          event.animal_id === draft.animal_id && event.payload.birth_event_id === draft.agenda.metadata.birth_event_id)),
    );
    const occupiedIds = await db.ops_sanitario_agenda_v2.bulkGet(
      drafts.map((draft) => draft.agenda.id),
    );
    if (occupiedIds.some((row) => row && row.fazenda_id !== input.fazendaId))
      throw new Error("POSTPARTUM_AGENDA_SCOPE_MISMATCH");
    // Also protect non-sanitary intentions left pending without a materialized row.
    const ops = built.ops.filter(
      (op) =>
        !(
          op.table === "agenda_itens" &&
          op.action === "INSERT" &&
          (blockedIds.has(op.record.id) || blockedKeys.has(op.record.dedup_key))
        ),
    );
    const sync = readSanitaryPlanningSyncContextV2();
    const reason = await sanitaryUnavailableReason(context.role, sync, input.fazendaId, drafts);
    const permittedDrafts: SanitarioAgendaCreateDraftV2[] = reason
      ? []
      : drafts;
    assertContext(context, readContext(), input.fazendaId);
    await createGesture(input.fazendaId, ops, {
      clientTxId: txId,
      sanitarioAgendaV2: permittedDrafts,
      enqueueSanitarioAgendaV2: permittedDrafts.length > 0,
    });
    await restoreLocalInitialWeights(calves);
    await bundleInitialWeights(input.fazendaId, txId);
    assertContext(context, readContext(), input.fazendaId);
    assertPostPartumPlanningContext(permittedDrafts, sync);
    return {
      txId,
      replayed: false,
      weighedCount: built.weighedCount,
      umbigoCount: built.umbigoCount,
      agendaCount:
        ops.filter(
          (op) => op.table === "agenda_itens" && op.action === "INSERT",
        ).length + permittedDrafts.length,
      sanitary: {
        created: permittedDrafts.length + promoted,
        unavailable: reason ? drafts.length : 0,
        reason,
      },
    };
  });
}
