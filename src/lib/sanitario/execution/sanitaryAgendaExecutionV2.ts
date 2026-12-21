import { readProductRequirementMatchV2 } from "./sanitaryProductClassLinkV2";
import { allocateSanitarySequenceV3 } from "./sanitaryCollaborationV3";
import { readWithdrawalEvidenceCatalogV2 } from "./withdrawalEvidenceCatalogV2";
import { buildInventoryCostSnapshot } from "@/lib/inventory/costing";
import { env } from "@/lib/env";
import { db as defaultDb, type OfflineDB } from "@/lib/offline/db";
import {
  buildApplyFactualCoreOperation,
  buildSanitarioV2InventoryMovementOperation,
  createSanitarioV2Identity,
  isSanitarioV2PushEnabled,
  SANITARIO_V2_CONTRACT_VERSION,
  validateSanitarioV2Enqueue,
  writeSanitarioV2Queue,
  type SanitarioV2OperationIdentity,
} from "@/lib/offline/sanitarioV2Cutover";
import type {
  Evento,
  EventoAnimalLocalV2,
  EventoSanitario,
  InsumoMovimentacao,
  InsumoUnidadeBaseEnum,
  SanitarioAgendaAnimalLocalV2,
  SanitarioAgendaLocalV2,
  SanitarioTipoEnum,
} from "@/lib/offline/types";
import type { ExecutedProductTechnicalSnapshotV2 } from "@/lib/sanitario/rules/sanitarySnapshotsV2";
import { buildExecutedProductTechnicalSnapshotV2 } from "./executedProductTechnicalSnapshotV2";
import { projectOperationalWithdrawalLegacyFieldsV2 } from "./operationalWithdrawalSnapshotV2";
import { sanitaryProtocolExecutionRejectionsV2 } from "./sanitaryProtocolExecutionAuthorizationV2";
import { classSchemeExecutionEvidenceV2 } from "./sanitaryClassSchemeExecutionV2";
import {
  assertBirthNeonatalAgendaOrigin,
  birthNeonatalAgendaOrigin,
} from "@/lib/reproduction/neonatalAgendaExecution";
import { deterministicUuidFromText } from "@/lib/reproduction/deterministicUuid";
import { reproductiveCivilDate, reproductiveLocalInstant } from "@/lib/reproduction/status";
import { LOCAL_OWNERSHIP_KEY } from "@/lib/offline/db";

export type ExecuteSanitaryAgendaInputV2 = {
  assertCurrentContext?: () => void;
  fazendaId: string;
  agendaId: string;
  animalIds?: string[];
  clientOpId: string;
  executedAt: string;
  occurrencePrecision?: "day";
  // Explicit declaration of an already performed application; never permission to apply.
  registrationMode?: "executed_fact";
  responsibleName?: string;
  notes?: string;
  product?: {
    productId?: string;
    productName: string;
    productClass?: string | null;
    productClassGroupId?: string | null;
    inventoryLotId?: string | null;
    quantityConsumed?: number | null;
    unit?: string | null;
  };
  application?: {
    dose?: number | null;
    doseUnit?: string | null;
    route?: string | null;
  };
  confirmation: {
    userConfirmedExecution: true;
    userConfirmedStockMovement?: boolean;
    userConfirmedWithdrawal?: boolean;
  };
  sync?: {
    clientId: string;
    projectRef: string;
  };
};

export type ExecuteSanitaryAgendaResultV2 = {
  eventId: string;
  agendaId: string;
  clientOpId: string;
  agendaStatus: "executed" | "open";
  createsEvent: true;
  createsStockMovement: boolean;
  createsActiveWithdrawal: boolean;
};

export type SanitaryAgendaBatchItemStatusV2 =
  | "EXECUTADO"
  | "FALHOU"
  | "NAO_EXECUTADO";

export type SanitaryAgendaBatchItemResultV2 = {
  agendaId: string;
  clientOpId: string;
  status: SanitaryAgendaBatchItemStatusV2;
  retryAvailable: boolean;
  result?: ExecuteSanitaryAgendaResultV2;
  errorMessage?: string;
};

export type SanitaryAgendaBatchResultV2 = {
  items: SanitaryAgendaBatchItemResultV2[];
  executedCount: number;
  failedCount: number;
  notExecutedCount: number;
  retryAvailableCount: number;
};

export type SanitaryAgendaExecutionDbV2 = Pick<
  OfflineDB,
  | "local_sanitario_participacoes"
  | "ops_sanitario_agenda_v2"
  | "ops_sanitario_agenda_animais_v2"
  | "event_eventos"
  | "event_eventos_sanitario"
  | "event_eventos_animais"
  | "event_eventos_reproducao"
  | "local_ownership"
  | "state_insumos"
  | "state_insumo_lotes"
  | "state_insumo_movimentacoes"
  | "catalog_sanitario_produto_carencia_rules_v2"
  | "catalog_sanitario_produto_carencia_fontes_v2"
  | "catalog_sanitario_produto_class_links_v2"
  | "catalog_sanitario_product_classes_v2"
  | "catalog_sanitario_product_class_group_members_v2"
  | "catalog_sanitario_produtos_v2"
  | "catalog_sanitario_protocolos_v2"
  | "catalog_sanitario_protocolo_itens_versions_v2"
  | "catalog_sanitario_fontes_tecnicas_v2"
  | "catalog_sanitario_fonte_cobertura_campos_v2"
  | "catalog_sanitario_produto_fontes_v2"
  | "catalog_sanitario_produto_dose_rules_v2"
  | "catalog_sanitario_produto_especie_autorizacao_v2"
  | "state_animais"
  | "state_fazenda_sanidade_config"
  | "sync_sanitario_v2_cutovers"
  | "queue_gestures"
  | "queue_ops"
  | "transaction"
>;

type ProductRequirementKindV2 =
  | "specific_product"
  | "product_class"
  | "product_class_group"
  | "none"
  | string;

type WithdrawalResolutionV2 = {
  carneDias: number | null;
  leiteDias: number | null;
  carneAte: string | null;
  leiteAte: string | null;
  createsActiveWithdrawal: boolean;
  reason: string;
};

const PRODUCT_REQUIRED_KINDS = new Set([
  "specific_product",
  "product_class",
  "product_class_group",
]);
const CATALOG_REVIEW_NOTICE =
  "Aplicação realizada registrada com pendências ou restrições no catálogo. O registro não autoriza nova aplicação nem comprova carência.";

function readRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function readString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeDateTime(value: string | undefined): string | null {
  if (!value) return null;
  const dateOnly = /^(\d{4}-\d{2}-\d{2})$/.exec(value)?.[1];
  const candidate = dateOnly ? reproductiveLocalInstant(dateOnly, "12:00")?.toISOString() : value;
  if (!candidate) return null;
  const date = new Date(candidate);
  if (!Number.isFinite(date.getTime())) return null;
  const iso = date.toISOString();
  if (dateOnly && iso.slice(0, 10) !== dateOnly) return null;
  return iso;
}

function eventIdFor(
  input: Pick<ExecuteSanitaryAgendaInputV2, "agendaId" | "clientOpId">,
  syncEnabled: boolean,
) {
  return syncEnabled
    ? input.clientOpId
    : `sanitary-agenda-execution-v2:${input.agendaId}:${input.clientOpId}`;
}

function createUuid() {
  const id = globalThis.crypto?.randomUUID?.();
  if (!id) throw new Error("SANITARY_AGENDA_EXECUTION_UUID_UNAVAILABLE");
  return id;
}

function configuredProjectRef() {
  try {
    const host = new URL(env.supabaseUrl).hostname;
    return ["localhost", "127.0.0.1", "[::1]"].includes(host)
      ? "local"
      : (host.split(".")[0] ?? "");
  } catch {
    return null;
  }
}

function resolveConfiguredSync(input: ExecuteSanitaryAgendaInputV2) {
  if (input.sync) return input.sync;
  if (typeof localStorage === "undefined") return null;
  const projectRef = configuredProjectRef();
  if (!projectRef || !isSanitarioV2PushEnabled(projectRef)) return null;
  const clientStorageKey = "gestao_agro_client_id";
  const existingClientId = localStorage.getItem(clientStorageKey);
  const clientId = existingClientId ?? `browser:${createUuid()}`;
  if (!existingClientId) localStorage.setItem(clientStorageKey, clientId);
  return { clientId, projectRef };
}

function productRequirementKind(
  agenda: SanitarioAgendaLocalV2,
): ProductRequirementKindV2 {
  return (
    readString(
      agenda.metadata.productRequirementKind,
      agenda.protocol_item_snapshot.productRequirementKind,
      agenda.protocol_item_snapshot.product_requirement_kind,
    ) ?? "none"
  );
}

function expectedProductClass(agenda: SanitarioAgendaLocalV2): string | null {
  return readString(
    agenda.produto_classe,
    agenda.metadata.productClass,
    agenda.protocol_item_snapshot.productClass,
    agenda.protocol_item_snapshot.product_class,
  );
}

function expectedProductId(agenda: SanitarioAgendaLocalV2): string | null {
  const productSnapshot = readRecord(agenda.produto_snapshot);
  return readString(
    agenda.produto_veterinario_id,
    productSnapshot.productId,
    productSnapshot.plannedProductId,
    agenda.protocol_item_snapshot.productId,
    agenda.protocol_item_snapshot.product_id,
  );
}

function itemKey(agenda: SanitarioAgendaLocalV2): string | null {
  return readString(
    agenda.metadata.itemKey,
    agenda.protocol_item_snapshot.itemKey,
    agenda.protocol_item_snapshot.logicalItemKey,
    agenda.protocol_item_snapshot.logical_item_key,
  );
}

function actionTypeToSanitaryType(
  actionType: string | null,
): SanitarioTipoEnum {
  if (actionType === "cura_umbigo" || actionType === "revisao_neonatal")
    return "medicamento";
  if (actionType === "vermifugacao") return "vermifugacao";
  if (
    actionType === "medicamento" ||
    actionType === "tratamento" ||
    actionType === "exame"
  ) {
    return "medicamento";
  }
  return "vacinacao";
}

function actionType(agenda: SanitarioAgendaLocalV2): string | null {
  return readString(
    agenda.protocol_item_snapshot.actionType,
    agenda.protocol_item_snapshot.action_type,
    agenda.acao_sanitaria,
  );
}

function targetAnimalIds(
  entries: SanitarioAgendaAnimalLocalV2[],
  agenda: SanitarioAgendaLocalV2,
) {
  const metadata = readRecord(agenda.metadata);
  const target = readRecord(metadata.target);
  const targetAnimalIds = Array.isArray(metadata.targetAnimalIds)
    ? metadata.targetAnimalIds.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  const directAnimal =
    target.scope === "animal" && typeof target.id === "string"
      ? [target.id]
      : [];
  return Array.from(
    new Set([
      ...entries.map((entry) => entry.animal_id),
      ...targetAnimalIds,
      ...directAnimal,
    ]),
  )
    .filter(Boolean)
    .sort();
}

// Short ordered validation ledger; splitting it would scatter rejection ordering.
// Covered by sanitaryAgendaExecutionV2.test.ts (invalid input and future dates).
// fallow-ignore-next-line complexity
function validateExecutionInput(input: ExecuteSanitaryAgendaInputV2) {
  const rejected: string[] = [];
  const executedAt = normalizeDateTime(input.executedAt);
  if (!input.fazendaId) rejected.push("missing_fazenda_id");
  if (!input.agendaId) rejected.push("missing_agenda_id");
  if (!input.clientOpId) rejected.push("missing_client_op_id");
  if (!input.confirmation?.userConfirmedExecution)
    rejected.push("missing_confirmation");
  if (!input.executedAt) rejected.push("missing_executed_at");
  if (input.executedAt && !executedAt) rejected.push("invalid_executed_at");
  if (input.registrationMode === "executed_fact" && executedAt) {
    const now = new Date();
    const today = reproductiveCivilDate(now);
    const future = /^\d{4}-\d{2}-\d{2}$/.test(input.executedAt)
      ? input.executedAt > today
      : new Date(executedAt).getTime() > now.getTime();
    if (future) rejected.push("execution_not_yet_occurred");
  }
  return { ok: rejected.length === 0, rejected, executedAt };
}

function isValidExecutionDateTime(value: string | undefined) {
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/i.exec(
      value ?? "",
    );
  if (!match) return false;

  const [, dateKey, hourText, minuteText, secondText = "00", fraction, zone] =
    match;
  const calendarDate = new Date(`${dateKey}T00:00:00.000Z`);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (
    !Number.isFinite(calendarDate.getTime()) ||
    calendarDate.toISOString().slice(0, 10) !== dateKey ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }

  if (zone && zone.toUpperCase() !== "Z") {
    const offset = /^[+-](\d{2}):(\d{2})$/.exec(zone);
    if (!offset) return false;
    const offsetHours = Number(offset[1]);
    const offsetMinutes = Number(offset[2]);
    if (
      offsetHours > 14 ||
      offsetMinutes > 59 ||
      (offsetHours === 14 && offsetMinutes !== 0)
    ) {
      return false;
    }
  }

  const parsed = new Date(value!);
  if (!Number.isFinite(parsed.getTime())) return false;
  if (zone) return true;

  const [year, month, day] = dateKey.split("-").map(Number);
  const milliseconds = Number((fraction ?? "").padEnd(3, "0")) || 0;
  return (
    parsed.getFullYear() === year &&
    parsed.getMonth() + 1 === month &&
    parsed.getDate() === day &&
    parsed.getHours() === hour &&
    parsed.getMinutes() === minute &&
    parsed.getSeconds() === second &&
    parsed.getMilliseconds() === milliseconds
  );
}

function civilDateInSaoPaulo(occurredAt: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(occurredAt));
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return `${year}-${month}-${day}`;
}

function validateAgainstAgenda(input: {
  agenda: SanitarioAgendaLocalV2;
  agendaAnimals: SanitarioAgendaAnimalLocalV2[];
  request: ExecuteSanitaryAgendaInputV2;
}) {
  const { agenda, agendaAnimals, request } = input;
  const rejected: string[] = [];
  const requirement = productRequirementKind(agenda);
  const requiresProduct = PRODUCT_REQUIRED_KINDS.has(requirement);
  const realProductName = request.product?.productName?.trim();
  const dose = request.application?.dose ?? null;
  const doseUnit = request.application?.doseUnit?.trim();
  const route = request.application?.route?.trim();
  const animals = targetAnimalIds(agendaAnimals, agenda);
  const metadata = readRecord(agenda.metadata);

  if (agenda.fazenda_id !== request.fazendaId || agenda.deleted_at) {
    rejected.push("agenda_not_found");
  }
  if (
    (!agenda.protocolo_id || !itemKey(agenda)) &&
    !birthNeonatalAgendaOrigin(agenda)
  )
    rejected.push("missing_protocol_item");
  if (!agenda.lote_id && animals.length === 0) rejected.push("missing_target");
  if (
    metadata.source === "sanitary_precheck_preview_v2" &&
    metadata.targetAnimalScope !== "lote_sem_animais_explicitos" &&
    animals.length === 0
  ) {
    rejected.push("missing_target_animals");
  }
  if (agenda.status !== "programada") rejected.push("agenda_not_executable");
  if (requiresProduct && (!request.product?.productId || !realProductName)) {
    rejected.push("missing_registered_product");
  }
  if ((requiresProduct || realProductName) && (!dose || dose <= 0))
    rejected.push("missing_dose");
  if ((requiresProduct || realProductName) && !doseUnit)
    rejected.push("missing_dose_unit");
  if ((requiresProduct || realProductName) && !route)
    rejected.push("missing_route");

  const plannedProductId = expectedProductId(agenda);
  if (
    requirement === "specific_product" &&
    plannedProductId &&
    request.product?.productId &&
    request.product.productId !== plannedProductId
  ) {
    rejected.push("product_mismatch");
  }

  return { ok: rejected.length === 0, rejected, targetAnimalIds: animals };
}

async function findExistingExecution(
  db: SanitaryAgendaExecutionDbV2,
  input: ExecuteSanitaryAgendaInputV2,
  neonatal = false,
) {
  // Canonical pull preserves the factual UUID, not local legacy source aliases.
  const eventId = input.animalIds ? input.clientOpId : eventIdFor(input, false);
  const byId = await db.event_eventos.get(eventId);
  if (byId && byId.fazenda_id === input.fazendaId && !byId.deleted_at)
    return byId;
  return db.event_eventos
    .where("fazenda_id")
    .equals(input.fazendaId)
    .filter(
      (event) =>
        !event.deleted_at &&
        ((neonatal && event.source_sanitario_agenda_v2_id === input.agendaId) ||
          (event.source_task_id === input.agendaId &&
            event.source_client_op_id === input.clientOpId)),
    )
    .first();
}

function withdrawalResolution(
  snapshot: ExecutedProductTechnicalSnapshotV2 | null,
): WithdrawalResolutionV2 {
  return projectOperationalWithdrawalLegacyFieldsV2(
    snapshot?.withdrawalSnapshot,
  );
}

function readAgendaProtocol(
  db: SanitaryAgendaExecutionDbV2,
  id: string | null,
) {
  return id ? db.catalog_sanitario_protocolos_v2.get(id) : undefined;
}

function readAgendaProtocolItem(
  db: SanitaryAgendaExecutionDbV2,
  id: string | null,
) {
  return id
    ? db.catalog_sanitario_protocolo_itens_versions_v2.get(id)
    : undefined;
}

function syncMeta(
  input: ExecuteSanitaryAgendaInputV2,
  now: string,
  identity?: SanitarioV2OperationIdentity,
  clientId = "sanitary-agenda-execution-v2",
) {
  return {
    client_id: clientId,
    client_op_id: identity?.clientOpId ?? input.clientOpId,
    client_tx_id: identity?.clientTxId ?? null,
    client_recorded_at: now,
    server_received_at: now,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
}

function buildRecords(input: {
  request: ExecuteSanitaryAgendaInputV2;
  agenda: SanitarioAgendaLocalV2;
  agendaAnimals: SanitarioAgendaAnimalLocalV2[];
  executedAt: string;
  targetAnimalIds: string[];
  withdrawal: WithdrawalResolutionV2;
  productTechnicalSnapshot: ExecutedProductTechnicalSnapshotV2 | null;
  inventory?: {
    insumoId: string;
    inventoryLotId: string;
    unit: InsumoUnidadeBaseEnum;
    costUnit: number | null;
    costTotal: number | null;
  } | null;
  factualIdentity?: SanitarioV2OperationIdentity;
  movementIdentity?: SanitarioV2OperationIdentity;
  clientId?: string;
  catalogReviewWarnings?: string[];
}) {
  const {
    request,
    agenda,
    executedAt,
    targetAnimalIds,
    withdrawal,
    productTechnicalSnapshot,
    inventory,
    factualIdentity,
    movementIdentity,
  } = input;
  const now = new Date().toISOString();
  const meta = syncMeta(request, now, factualIdentity, input.clientId);
  const movementMeta = syncMeta(request, now, movementIdentity, input.clientId);
  const eventId = eventIdFor(request, Boolean(factualIdentity));
  const productName =
    request.product?.productName.trim() || "Produto não informado";
  const productSnapshot = {
    productId: request.product?.productId ?? null,
    productName,
    productClass: productTechnicalSnapshot
      ? (productTechnicalSnapshot.productClassLinks?.[0]?.classKey ?? null)
      : (request.product?.productClass ?? null),
    productClassGroupId:
      request.product?.productClassGroupId ??
      readString(
        agenda.metadata.productClassGroupId,
        agenda.protocol_item_snapshot.productClassGroupId,
      ),
    dose: request.application?.dose ?? null,
    doseUnit: request.application?.doseUnit ?? null,
    route: request.application?.route ?? null,
    inventoryLotId: inventory?.inventoryLotId ?? null,
    quantityConsumed: request.product?.quantityConsumed ?? null,
    unit: inventory?.unit ?? null,
  };
  const payload = {
    schema: "sanitary_agenda_execution_v2",
    ...(request.occurrencePrecision === "day" ? { occurrence_precision: "day", occurrence_date: request.executedAt } : {}),
    agenda_id: agenda.id,
    client_op_id: request.clientOpId,
    creates_event: true,
    creates_stock_movement: Boolean(inventory),
    creates_active_withdrawal: withdrawal.createsActiveWithdrawal,
    animal_ids: targetAnimalIds,
    target_animal_ids: targetAnimalIds,
    produto_veterinario_id: null,
    product: productSnapshot,
    withdrawal: {
      reason: withdrawal.reason,
      rule_snapshot: productTechnicalSnapshot?.withdrawalSnapshot ?? null,
      source_evento_id: eventId,
    },
    warnings: [
      ...(request.registrationMode === "executed_fact"
        ? [
            "Registro retrospectivo: a curadoria pode mudar e não autoriza usos futuros.",
          ]
        : []),
      ...(input.catalogReviewWarnings?.length ? [CATALOG_REVIEW_NOTICE] : []),
      ...(request.product && !request.product.inventoryLotId
        ? ["Produto informado sem baixa de estoque."]
        : []),
      ...(productRequirementKind(agenda) === "product_class_group"
        ? [
            "Grupo técnico não define dose nem carência. A carência só será calculada se houver regra explícita para o produto executado.",
          ]
        : []),
    ],
    registration_mode: request.registrationMode ?? "catalog_checked_record",
    prospective_authorization: false,
    catalog_review_warnings: input.catalogReviewWarnings ?? [],
  };

  const event: Evento = {
    id: eventId,
    fazenda_id: request.fazendaId,
    dominio: "sanitario",
    occurred_at: executedAt,
    occurred_on: civilDateInSaoPaulo(executedAt),
    animal_id: targetAnimalIds.length === 1 ? targetAnimalIds[0] : null,
    lote_id: agenda.lote_id,
    source_task_id: agenda.id,
    source_tx_id: null,
    source_client_op_id: request.clientOpId,
    corrige_evento_id: null,
    sanitario_caso_id: null,
    observacoes: request.notes?.trim() || null,
    payload,
    source_sanitario_agenda_v2_id: factualIdentity ? agenda.id : null,
    sanitario_sync_v2_nature: "primary_execution",
    sanitario_contract_version: SANITARIO_V2_CONTRACT_VERSION,
    domain_op_id: factualIdentity?.domainOpId ?? null,
    ...meta,
  };

  const detail: EventoSanitario = {
    evento_id: eventId,
    fazenda_id: request.fazendaId,
    tipo: actionTypeToSanitaryType(actionType(agenda)),
    produto: productName,
    produto_veterinario_id: null,
    produto_sanitario_v2_id: request.product?.productId ?? null,
    produto_snapshot: productTechnicalSnapshot,
    insumo_id: inventory?.insumoId ?? null,
    produto_nome_snapshot: productName,
    estoque_lote_id: request.product?.inventoryLotId ?? null,
    estoque_lote_codigo_snapshot: request.product?.inventoryLotId ?? null,
    lote_fabricante: null,
    validade_produto: null,
    dose_quantidade: request.application?.dose ?? null,
    dose_unidade: request.application?.doseUnit ?? null,
    via_aplicacao: request.application?.route ?? null,
    responsavel_nome: request.responsibleName?.trim() || null,
    responsavel_tipo: request.responsibleName?.trim() ? "informado" : null,
    carencia_carne_dias: withdrawal.carneDias,
    carencia_leite_dias: withdrawal.leiteDias,
    carencia_carne_ate: withdrawal.carneAte,
    carencia_leite_ate: withdrawal.leiteAte,
    custo_unitario_snapshot: inventory?.costUnit ?? null,
    custo_total_snapshot: inventory?.costTotal ?? null,
    protocol_item_version_id: agenda.protocol_item_version_id,
    protocol_item_logical_key: itemKey(agenda),
    protocol_item_version: readNumber(agenda.protocol_item_snapshot.version),
    protocol_item_snapshot: agenda.protocol_item_snapshot,
    sanitario_contract_version: SANITARIO_V2_CONTRACT_VERSION,
    domain_op_id: factualIdentity?.domainOpId ?? null,
    payload,
    ...meta,
  };

  const movement: InsumoMovimentacao | null = inventory
    ? {
        id: eventId,
        fazenda_id: request.fazendaId,
        insumo_id: inventory.insumoId,
        insumo_lote_id: inventory.inventoryLotId,
        tipo: "consumo_sanitario",
        quantidade_base: request.product?.quantityConsumed ?? 0,
        unidade_base: inventory.unit,
        occurred_at: executedAt,
        source_evento_id: eventId,
        source_evento_dominio: "sanitario",
        animal_id: targetAnimalIds.length === 1 ? targetAnimalIds[0] : null,
        rebanho_lote_id: agenda.lote_id,
        pasto_id: null,
        observacoes: request.notes?.trim() || null,
        custo_unitario_snapshot: inventory.costUnit,
        custo_total_snapshot: inventory.costTotal,
        payload: {
          origem_movimentacao: "baixa_automatica_evento",
          source_evento_id: eventId,
          source: "sanitary_agenda_execution_v2",
        },
        domain_op_id: movementIdentity?.domainOpId ?? null,
        ...movementMeta,
      }
    : null;

  const eventAnimals: EventoAnimalLocalV2[] = targetAnimalIds.map(
    (animalId) => ({
      id: birthNeonatalAgendaOrigin(agenda)
        ? deterministicUuidFromText(`${eventId}:animal:${animalId}`)
        : createUuid(),
      fazenda_id: request.fazendaId,
      evento_id: eventId,
      animal_id: animalId,
      created_at: now,
    }),
  );

  return { event, detail, movement, eventAnimals, now, payload };
}

function mergeCatalogReviewNotices(
  currentWarnings: string[],
  previousWarnings: string[],
) {
  return [
    ...(currentWarnings.length ? [CATALOG_REVIEW_NOTICE] : []),
    ...previousWarnings.filter((warning) => warning !== CATALOG_REVIEW_NOTICE),
  ];
}

// Called only inside executeSanitaryAgendaV2's existing Dexie transaction/stores.
async function applyExecutionInventory(
  localDb: SanitaryAgendaExecutionDbV2,
  records: ReturnType<typeof buildRecords>,
  fazendaId: string,
) {
  const movement = records.movement;
  if (!movement) return;
  const lot = await localDb.state_insumo_lotes.get(movement.insumo_lote_id);
  if (!lot || lot.fazenda_id !== fazendaId || lot.deleted_at) {
    throw new Error(
      "SANITARY_AGENDA_EXECUTION_REJECTED:inventory_lot_not_found",
    );
  }
  if (lot.saldo_atual_base < movement.quantidade_base) {
    throw new Error(
      "SANITARY_AGENDA_EXECUTION_REJECTED:insufficient_stock_balance",
    );
  }
  await localDb.state_insumo_movimentacoes.put(movement);
  await localDb.state_insumo_lotes.update(lot.id, {
    saldo_atual_base: lot.saldo_atual_base - movement.quantidade_base,
    updated_at: records.now,
  });
}

export async function executeSanitaryAgendaV2(
  input: ExecuteSanitaryAgendaInputV2,
  localDb: SanitaryAgendaExecutionDbV2 = defaultDb,
): Promise<ExecuteSanitaryAgendaResultV2> {
  const basicValidation = validateExecutionInput(input);
  if (!basicValidation.ok || !basicValidation.executedAt) {
    throw new Error(
      `SANITARY_AGENDA_EXECUTION_REJECTED:${basicValidation.rejected.join(",")}`,
    );
  }

  const agenda = await localDb.ops_sanitario_agenda_v2.get(input.agendaId);
  const neonatal = agenda && birthNeonatalAgendaOrigin(agenda);
  if (input.occurrencePrecision === "day") {
    if (!neonatal || input.registrationMode !== "executed_fact" || !/^\d{4}-\d{2}-\d{2}$/.test(input.executedAt))
      throw new Error("SANITARY_AGENDA_EXECUTION_REJECTED:invalid_day_precision");
    const calf = await localDb.state_animais.get(neonatal.calfId);
    if (!calf?.data_nascimento || input.executedAt < calf.data_nascimento)
      throw new Error("SANITARY_AGENDA_EXECUTION_REJECTED:execution_before_birth");
  }
  if (input.animalIds && neonatal)
    throw new Error("SANITARIO_V3_NEONATAL_REQUIRES_SEPARATE_ACCEPTANCE");
  // A neonatal intention has exactly one validated target, but still uses the
  // authoritative V3 participation protocol and its remote confirmation.
  if (neonatal) input = { ...input, animalIds: [neonatal.calfId] };
  const progressive = Boolean(input.animalIds);
  const requestIdentity = JSON.stringify({
    fazendaId: input.fazendaId,
    agendaId: input.agendaId,
    animalIds: [...(input.animalIds ?? [])].sort(),
    executedAt: input.executedAt,
    product: input.product,
    application: input.application,
    responsibleName: input.responsibleName,
    notes: input.notes,
    confirmation: input.confirmation,
  });
  const ownership = progressive
    ? await (
        await import("@/lib/offline/localReadBoundary")
      ).getCurrentLocalReadOwnership()
    : null;
  if (progressive && ownership?.status !== "OWNED")
    throw new Error("SANITARIO_V3_OWNERSHIP_REQUIRED");
  let neonatalOwner: string | null = null;
  const sync = neonatal
    ? (input.sync ??
      (
        await import("@/lib/sanitario/agenda/sanitaryPlanningSyncV2")
      ).readSanitaryPlanningSyncContextV2() ??
      null)
    : resolveConfiguredSync(input);
  if (neonatal) {
    input.assertCurrentContext?.();
    if (input.registrationMode !== "executed_fact" || !sync)
      throw new Error("NEONATAL_EXECUTION_REQUIRES_SYNC_V2");
    const ownership = await (
      await import("@/lib/offline/localReadBoundary")
    ).getCurrentLocalReadOwnership();
    if (ownership.status !== "OWNED")
      throw new Error("NEONATAL_EXECUTION_OWNERSHIP_CHANGED");
    neonatalOwner = ownership.currentUserId;
    input.assertCurrentContext?.();
  }
  if (progressive && !sync) throw new Error("SANITARIO_V3_SYNC_REQUIRED");
  const existing = await findExistingExecution(localDb, input, !!neonatal);
  if (existing) {
    if (neonatal && (existing.sanitario_v3_confirmation === "collision" || existing.sanitario_v3_confirmation === "late" ||
        (await localDb.queue_ops.toArray()).some(op => op.sync_state === "REJECTED" && op.record?.payload?.event?.id === existing.id)))
      throw new Error("NEONATAL_EXECUTION_REQUIRES_FACT_RECONCILIATION");
    if (progressive && existing.payload.v3_request_identity !== requestIdentity)
      throw new Error("SANITARIO_V3_IDENTITY_REUSE_DIVERGENT_PAYLOAD");
    const existingDetail = await localDb.event_eventos_sanitario.get(
      existing.id,
    );
    return {
      eventId: existing.id,
      agendaId: input.agendaId,
      clientOpId: input.clientOpId,
      agendaStatus: progressive ? "open" : "executed",
      createsEvent: true,
      createsStockMovement: false,
      createsActiveWithdrawal:
        !progressive &&
        withdrawalResolution(
          existingDetail?.produto_snapshot as ExecutedProductTechnicalSnapshotV2 | null,
        ).createsActiveWithdrawal,
    };
  }

  if (!agenda || agenda.deleted_at || agenda.fazenda_id !== input.fazendaId) {
    throw new Error("SANITARY_AGENDA_EXECUTION_REJECTED:agenda_not_found");
  }
  if (agenda.execution_evento_id) {
    const existingDetail = await localDb.event_eventos_sanitario.get(
      agenda.execution_evento_id,
    );
    return {
      eventId: agenda.execution_evento_id,
      agendaId: agenda.id,
      clientOpId: input.clientOpId,
      agendaStatus: "executed",
      createsEvent: true,
      createsStockMovement: false,
      createsActiveWithdrawal:
        !progressive &&
        withdrawalResolution(
          existingDetail?.produto_snapshot as ExecutedProductTechnicalSnapshotV2 | null,
        ).createsActiveWithdrawal,
    };
  }

  if (input.occurrencePrecision !== "day" && !isValidExecutionDateTime(input.executedAt)) {
    const reason = /^\d{4}-\d{2}-\d{2}$/.test(input.executedAt)
      ? "missing_execution_time"
      : "invalid_executed_at";
    throw new Error(`SANITARY_AGENDA_EXECUTION_REJECTED:${reason}`);
  }

  let agendaAnimals = await localDb.ops_sanitario_agenda_animais_v2
    .where("agenda_id")
    .equals(input.agendaId)
    .toArray();
  if (progressive) {
    const ids = input.animalIds!;
    if (
      !ids.length ||
      ids.length > 500 ||
      new Set(ids).size !== ids.length ||
      !agenda.obrigacao_origem_agenda_id ||
      ids.some(
        (id) =>
          !agendaAnimals.some(
            (a) => a.animal_id === id && a.fazenda_id === input.fazendaId,
          ),
      )
    )
      throw new Error("SANITARIO_V3_INVALID_SUBSET");
    agendaAnimals = agendaAnimals.filter((a) => ids.includes(a.animal_id));
    const targets = await localDb.state_animais.bulkGet(ids);
    if (
      targets.some(
        (a) => !a || a.deleted_at || a.fazenda_id !== input.fazendaId,
      )
    )
      throw new Error("SANITARIO_V3_ANIMAL_SCOPE_INVALID");
  }
  const agendaValidation = validateAgainstAgenda({
    agenda,
    agendaAnimals,
    request: input,
  });
  if (!agendaValidation.ok) {
    throw new Error(
      `SANITARY_AGENDA_EXECUTION_REJECTED:${agendaValidation.rejected.join(",")}`,
    );
  }
  if (
    neonatal &&
    agendaAnimals.some(
      (entry) =>
        entry.planned_status !== "planejado" || entry.execution_evento_id,
    )
  ) {
    throw new Error("NEONATAL_EXECUTION_REQUIRES_FACT_RECONCILIATION");
  }

  const assertProtocolAuthorization = async (
    current: SanitarioAgendaLocalV2,
  ) => {
    if (neonatal && birthNeonatalAgendaOrigin(current)) {
      await assertBirthNeonatalAgendaOrigin(current, agendaAnimals, localDb);
      return [];
    }
    const [protocol, item, farmConfig] = await Promise.all([
      readAgendaProtocol(localDb, current.protocolo_id),
      readAgendaProtocolItem(localDb, current.protocol_item_version_id),
      localDb.state_fazenda_sanidade_config.get(current.fazenda_id),
    ]);
    const uf = farmConfig?.deleted_at ? null : farmConfig?.uf;
    const rejected = sanitaryProtocolExecutionRejectionsV2(
      current,
      protocol,
      item,
      uf,
      input.registrationMode,
    );
    if (rejected.length) {
      throw new Error(
        `SANITARY_AGENDA_EXECUTION_REJECTED:${rejected.join(",")}`,
      );
    }
    return input.registrationMode === "executed_fact"
      ? sanitaryProtocolExecutionRejectionsV2(current, protocol, item, uf)
      : [];
  };
  let productTechnicalSnapshot: ExecutedProductTechnicalSnapshotV2 | null = null;
  const catalogReviewWarnings = await assertProtocolAuthorization(agenda);
  // Keep the short availability/identity/class checks together and ordered.
  // Covered by sanitaryAgendaExecutionV2.test.ts, including factual/pending curation.
  // fallow-ignore-next-line complexity
  const assertProductApproval = async (current: SanitarioAgendaLocalV2) => {
    if (!input.product?.productId) return [];
    const product = await localDb.catalog_sanitario_produtos_v2.get(
      input.product.productId,
    );
    if (
      !product ||
      product.deleted_at ||
      (input.registrationMode !== "executed_fact" &&
        product.status_curatorial !== "ativo")
    ) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:technical_product_not_approved",
      );
    }
    if (product.nome_comercial.trim() !== input.product.productName.trim()) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:product_identity_mismatch",
      );
    }
    const warnings = product.status_curatorial !== "ativo" ? [`product_curation_${product.status_curatorial}`] : [];
    const kind = productRequirementKind(current);
    if (kind === "product_class" || kind === "product_class_group") {
      const match = await readProductRequirementMatchV2(localDb, product.id, {
        kind, classKey: expectedProductClass(current),
        groupId: readString(current.metadata.productClassGroupId, current.protocol_item_snapshot.productClassGroupId, current.protocol_item_snapshot.product_class_group_id),
      }, current.fazenda_id);
      if (!match.matches) {
        if (input.registrationMode !== "executed_fact") throw new Error("SANITARY_AGENDA_EXECUTION_REJECTED:product_class_mismatch");
        warnings.push("product_class_unverified");
      }
      if (productTechnicalSnapshot) productTechnicalSnapshot.productClassLinks = match.links;
    }
    const evidence = current.protocol_item_snapshot.planningEvidence as
      | Record<string, unknown>
      | undefined;
    if (
      evidence?.planningScope === "class_scheme" &&
      (!product.registro_numero?.trim() ||
        product.metadata.registration_current_validity !== "verified")
    ) {
      if (input.registrationMode !== "executed_fact")
        throw new Error(
          "SANITARY_AGENDA_EXECUTION_REJECTED:product_registration_unverified",
        );
      warnings.push("product_registration_unverified");
    }
    return warnings;
  };
  catalogReviewWarnings.push(...(await assertProductApproval(agenda)));

  const factualIdentity = sync
    ? {
        clientTxId: progressive
          ? deterministicUuidFromText(`${input.clientOpId}:tx`)
          : neonatal
            ? deterministicUuidFromText(`${input.clientOpId}:tx`)
            : createUuid(),
        clientOpId: input.clientOpId,
        domainOpId: progressive
          ? deterministicUuidFromText(`${input.clientOpId}:domain`)
          : neonatal
            ? deterministicUuidFromText(`${input.clientOpId}:domain`)
            : createUuid(),
      }
    : undefined;
  const movementIdentity = factualIdentity
    ? createSanitarioV2Identity(factualIdentity.clientTxId)
    : undefined;

  if (
    input.product?.productId &&
    input.application?.dose &&
    input.application.doseUnit &&
    input.application.route
  ) {
    const [
      product,
      productSources,
      doseRules,
      withdrawalRules,
      speciesAuthorizations,
      animals,
      farmConfig,
    ] = await Promise.all([
      localDb.catalog_sanitario_produtos_v2.get(input.product.productId),
      localDb.catalog_sanitario_produto_fontes_v2
        .where("product_id")
        .equals(input.product.productId)
        .toArray(),
      localDb.catalog_sanitario_produto_dose_rules_v2
        .where("product_id")
        .equals(input.product.productId)
        .toArray(),
      localDb.catalog_sanitario_produto_carencia_rules_v2
        .where("product_id")
        .equals(input.product.productId)
        .toArray(),
      localDb.catalog_sanitario_produto_especie_autorizacao_v2
        .where("product_id")
        .equals(input.product.productId)
        .toArray(),
      localDb.state_animais.bulkGet(agendaValidation.targetAnimalIds),
      localDb.state_fazenda_sanidade_config.get(input.fazendaId),
    ]);
    const { withdrawalSources, sources, coverages } =
      await readWithdrawalEvidenceCatalogV2(
        localDb,
        withdrawalRules,
        productSources,
      );
    productTechnicalSnapshot = buildExecutedProductTechnicalSnapshotV2({
      eventId: eventIdFor(input, Boolean(factualIdentity)),
      fazendaId: input.fazendaId,
      executedProductId: input.product.productId,
      executedProductName: input.product.productName,
      executedProductClass: input.product.productClass,
      executedDose: {
        quantity: input.application.dose,
        unit: input.application.doseUnit,
      },
      executedRoute: input.application.route,
      animals: agendaValidation.targetAnimalIds.map((animalId, index) => ({
        animalId,
        speciesCode:
          animals[index]?.fazenda_id === input.fazendaId
            ? (animals[index]?.especie ?? null)
            : null,
        aptitude:
          farmConfig?.aptidao === "misto"
            ? "mista"
            : farmConfig?.aptidao === "corte" || farmConfig?.aptidao === "leite"
              ? farmConfig.aptidao
              : null,
      })),
      product: product ?? null,
      productSources,
      sources: sources.filter((entry): entry is NonNullable<typeof entry> =>
        Boolean(entry),
      ),
      coverages,
      doseRules,
      speciesAuthorizations,
      factualReferenceAt: basicValidation.executedAt,
      occurrencePrecision: input.occurrencePrecision,
      withdrawalRules,
      withdrawalSources,
    });
    await assertProductApproval(agenda);
    const planningEvidence = agenda.protocol_item_snapshot.planningEvidence as
      | Record<string, unknown>
      | undefined;
    if (planningEvidence?.planningScope === "class_scheme") {
      const compatibility = classSchemeExecutionEvidenceV2({
        agenda,
        snapshot: productTechnicalSnapshot,
        productSources,
        coverages,
        sources: sources.filter((entry): entry is NonNullable<typeof entry> =>
          Boolean(entry),
        ),
      });
      if (!compatibility) {
        if (input.registrationMode !== "executed_fact") {
          throw new Error(
            "SANITARY_AGENDA_EXECUTION_REJECTED:class_scheme_product_incompatible",
          );
        }
        catalogReviewWarnings.push("class_scheme_product_incompatible");
      } else {
        productTechnicalSnapshot.fieldEvidence.push(compatibility);
        if (
          compatibility.sourceRef &&
          !productTechnicalSnapshot.sourceRefs.some(
            (ref) => ref.id === compatibility.sourceRef!.id,
          )
        ) {
          productTechnicalSnapshot.sourceRefs.push(compatibility.sourceRef);
        }
      }
    }
  }
  const withdrawal = withdrawalResolution(productTechnicalSnapshot);

  const recheckClassScheme = async (
    current: SanitarioAgendaLocalV2,
  ): Promise<string[]> => {
    const evidence = current.protocol_item_snapshot.planningEvidence as
      | Record<string, unknown>
      | undefined;
    if (evidence?.planningScope !== "class_scheme" || !productTechnicalSnapshot)
      return [];
    if (
      JSON.stringify(current.protocol_item_snapshot) !==
      JSON.stringify(agenda.protocol_item_snapshot)
    ) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:class_scheme_planning_changed",
      );
    }
    const links = await localDb.catalog_sanitario_produto_fontes_v2
      .where("product_id")
      .equals(productTechnicalSnapshot.executedProductId)
      .toArray();
    const ids = Array.from(new Set(links.map((link) => link.source_id)));
    const [sources, coverages] = await Promise.all([
      localDb.catalog_sanitario_fontes_tecnicas_v2.bulkGet(ids),
      ids.length
        ? localDb.catalog_sanitario_fonte_cobertura_campos_v2
            .where("source_id")
            .anyOf(ids)
            .toArray()
        : Promise.resolve([]),
    ]);
    const compatibility = classSchemeExecutionEvidenceV2({
      agenda: current,
      snapshot: productTechnicalSnapshot,
      productSources: links,
      coverages,
      sources: sources.filter((s): s is NonNullable<typeof s> => Boolean(s)),
    });
    productTechnicalSnapshot.fieldEvidence =
      productTechnicalSnapshot.fieldEvidence.filter(
        (field) =>
          field.reason !== "class_scheme_product_compatibility_verified",
      );
    if (compatibility) {
      productTechnicalSnapshot.fieldEvidence.push(compatibility);
      return [];
    }
    if (input.registrationMode !== "executed_fact")
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:class_scheme_product_incompatible",
      );
    return ["class_scheme_product_incompatible"];
  };

  let inventory: {
    insumoId: string;
    inventoryLotId: string;
    unit: InsumoUnidadeBaseEnum;
    costUnit: number | null;
    costTotal: number | null;
  } | null = null;
  if (
    input.confirmation.userConfirmedStockMovement &&
    !input.product?.inventoryLotId
  ) {
    throw new Error("SANITARY_AGENDA_EXECUTION_REJECTED:missing_stock_lot");
  }
  if (input.product?.inventoryLotId) {
    if (!input.product.productId?.trim()) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:missing_stock_product",
      );
    }
    if (!input.confirmation.userConfirmedStockMovement) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:missing_stock_confirmation",
      );
    }
    if (
      !input.product.quantityConsumed ||
      input.product.quantityConsumed <= 0
    ) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:missing_stock_quantity",
      );
    }
    if (!input.product.unit?.trim()) {
      throw new Error("SANITARY_AGENDA_EXECUTION_REJECTED:missing_stock_unit");
    }
    const lot = await localDb.state_insumo_lotes.get(
      input.product.inventoryLotId,
    );
    if (!lot || lot.fazenda_id !== input.fazendaId || lot.deleted_at) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:inventory_lot_not_found",
      );
    }
    const supply = await localDb.state_insumos.get(lot.insumo_id);
    if (
      !supply ||
      supply.fazenda_id !== input.fazendaId ||
      supply.deleted_at ||
      !supply.ativo ||
      supply.tipo !== "sanitario" ||
      supply.sanitario_produto_v2_id !== input.product.productId
    ) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:inventory_product_link_mismatch",
      );
    }
    if (input.product.unit !== lot.unidade_base) {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:inventory_unit_mismatch",
      );
    }
    const cost = buildInventoryCostSnapshot({
      lot,
      quantidadeBase: input.product.quantityConsumed,
    });
    inventory = {
      insumoId: lot.insumo_id,
      inventoryLotId: lot.id,
      unit: input.product.unit as InsumoUnidadeBaseEnum,
      costUnit: cost.custo_unitario_snapshot,
      costTotal: cost.custo_total_snapshot,
    };
  }

  const records = buildRecords({
    request: input,
    agenda,
    agendaAnimals,
    executedAt: basicValidation.executedAt,
    targetAnimalIds: agendaValidation.targetAnimalIds,
    withdrawal,
    productTechnicalSnapshot,
    inventory,
    factualIdentity,
    movementIdentity,
    clientId: sync?.clientId,
    catalogReviewWarnings,
  });

  if (progressive) {
    Object.assign(records.payload, {
      sanitario_v3_progressive: true,
      v3_request_identity: requestIdentity,
      ...(records.movement
        ? {
            inventory_movement: {
              id: records.movement.id,
              insumo_id: records.movement.insumo_id,
              insumo_lote_id: records.movement.insumo_lote_id,
              quantidade_base: records.movement.quantidade_base,
              unidade_base: records.movement.unidade_base,
              client_op_id: records.movement.client_op_id,
              domain_op_id: records.movement.domain_op_id,
            },
          }
        : {}),
    });
    records.event.sanitario_v3_confirmation = "pending";
    records.detail.sanitario_v3_confirmation = "pending";
  }
  const factualOperation = factualIdentity
    ? buildApplyFactualCoreOperation(
        factualIdentity,
        records.event,
        records.detail,
        records.eventAnimals,
        agenda.revision ?? 0,
      )
    : null;
  const movementOperation =
    movementIdentity && records.movement
      ? buildSanitarioV2InventoryMovementOperation({
          identity: movementIdentity,
          event: records.event,
          detail: records.detail,
          movement: records.movement,
        })
      : null;
  if (sync && factualOperation) {
    if (localDb !== defaultDb) {
      throw new Error("SANITARY_AGENDA_EXECUTION_SYNC_REQUIRES_DEFAULT_DB");
    }
    await validateSanitarioV2Enqueue({
      fazendaId: input.fazendaId,
      projectRef: sync.projectRef,
      operations: [factualOperation],
    });
  }

  const assertNeonatalContext = async () => {
    if (!neonatal) return;
    input.assertCurrentContext?.();
    if (
      (await localDb.local_ownership.get(LOCAL_OWNERSHIP_KEY))
        ?.owner_user_id !== neonatalOwner
    )
      throw new Error("NEONATAL_EXECUTION_OWNERSHIP_CHANGED");
    await validateSanitarioV2Enqueue({
      fazendaId: input.fazendaId,
      projectRef: sync!.projectRef,
      operations: [factualOperation!],
    });
  };
  const assertNeonatalSnapshot = async (current: SanitarioAgendaLocalV2) => {
    if (!neonatal) return;
    await assertNeonatalContext();
    if (JSON.stringify(current) !== JSON.stringify(agenda)) {
      if (!current.execution_evento_id)
        throw new Error("NEONATAL_AGENDA_CHANGED");
    }
    const currentAnimals = await localDb.ops_sanitario_agenda_animais_v2
      .where("agenda_id")
      .equals(current.id)
      .toArray();
    await assertBirthNeonatalAgendaOrigin(current, currentAnimals, localDb);
    if (
      !current.execution_evento_id &&
      currentAnimals.some(
        (entry) =>
          entry.planned_status !== "planejado" || entry.execution_evento_id,
      )
    )
      throw new Error("NEONATAL_EXECUTION_REQUIRES_FACT_RECONCILIATION");
    if (
      JSON.stringify(targetAnimalIds(currentAnimals, current)) !==
      JSON.stringify(agendaValidation.targetAnimalIds)
    )
      throw new Error("NEONATAL_AGENDA_CHANGED");
  };

  const persistExecutionEffects = async () => {
    if (!progressive)
      await applyExecutionInventory(localDb, records, input.fazendaId);
    if (sync && factualOperation) {
      await writeSanitarioV2Queue({
        fazendaId: input.fazendaId,
        clientId: sync.clientId,
        operations: [factualOperation],
        companionOperations:
          !progressive && movementOperation ? [movementOperation] : [],
      });
    }
  };
  const persistLegacyCompletion = async () => {
    if (!progressive)
      await localDb.ops_sanitario_agenda_v2.update(input.agendaId, {
        status: "executada",
        execution_evento_id: records.event.id,
        updated_at: records.now,
        metadata: {
          ...agenda.metadata,
          execution: {
            status: "executed",
            eventId: records.event.id,
            executedAt: basicValidation.executedAt,
            clientOpId: input.clientOpId,
          },
        },
      });
    if (!progressive)
      await localDb.ops_sanitario_agenda_animais_v2.bulkPut(
        agendaAnimals.map((entry) => ({
          ...entry,
          planned_status: "executado",
          execution_evento_id: records.event.id,
          updated_at: records.now,
        })),
      );
  };
  const assertProgressiveOwnership = async () => {
    input.assertCurrentContext?.();
    if (
      progressive &&
      (await localDb.local_ownership.get(LOCAL_OWNERSHIP_KEY))
        ?.owner_user_id !== ownership?.currentUserId
    )
      throw new Error("SANITARIO_V3_OWNERSHIP_CHANGED");
  };
  const readExecutableAgenda = async () => {
    await assertProgressiveOwnership();
    const current = await localDb.ops_sanitario_agenda_v2.get(input.agendaId);
    if (
      !current ||
      current.deleted_at ||
      current.fazenda_id !== input.fazendaId
    ) {
      throw new Error("SANITARY_AGENDA_EXECUTION_REJECTED:agenda_not_found");
    }
    await assertNeonatalSnapshot(current);
    if (current.execution_evento_id) return current;
    if (current.status !== "programada") {
      throw new Error(
        "SANITARY_AGENDA_EXECUTION_REJECTED:agenda_not_executable",
      );
    }
    return current;
  };
  const assertParticipantsAvailableForExecution = async () => {
    const selectedAnimalIds = progressive ? input.animalIds! : agendaAnimals.map((entry) => entry.animal_id);
    const currentParticipants = await localDb.ops_sanitario_agenda_animais_v2.bulkGet(
      selectedAnimalIds.map((animalId) => [input.agendaId, animalId]),
    );
    if (currentParticipants.some((entry) => entry?.fazenda_id === input.fazendaId &&
      entry.planned_status === "nao_executado" && entry.not_executed_reason?.startsWith("obito:"))) {
      throw new Error("SANITARIO_PARTICIPANT_DECEASED");
    }
    if (currentParticipants.some((entry) => entry?.fazenda_id === input.fazendaId &&
      entry.planned_status === "nao_executado" && entry.not_executed_reason?.startsWith("retirada:"))) {
      throw new Error("SANITARIO_PARTICIPANT_WITHDRAWN");
    }
    const selectedAnimals = await localDb.state_animais.bulkGet(selectedAnimalIds);
    if (selectedAnimals.some((animal) => animal?.fazenda_id === input.fazendaId && animal.status === "retirado")) {
      throw new Error("SANITARIO_PARTICIPANT_WITHDRAWN");
    }
  };

  const committed = await localDb.transaction(
    "rw",
    [
      localDb.local_sanitario_participacoes,
      localDb.ops_sanitario_agenda_v2,
      localDb.ops_sanitario_agenda_animais_v2,
      localDb.event_eventos,
      localDb.event_eventos_sanitario,
      localDb.event_eventos_animais,
      localDb.event_eventos_reproducao,
      localDb.state_animais,
      localDb.local_ownership,
      localDb.sync_sanitario_v2_cutovers,
      localDb.state_insumo_lotes,
      localDb.state_insumo_movimentacoes,
      localDb.queue_gestures,
      localDb.queue_ops,
      localDb.catalog_sanitario_protocolos_v2,
      localDb.catalog_sanitario_protocolo_itens_versions_v2,
      localDb.state_fazenda_sanidade_config,
      localDb.catalog_sanitario_produtos_v2,
      localDb.catalog_sanitario_produto_class_links_v2,
      localDb.catalog_sanitario_product_classes_v2,
      localDb.catalog_sanitario_product_class_group_members_v2,
      localDb.catalog_sanitario_produto_fontes_v2,
      localDb.catalog_sanitario_fontes_tecnicas_v2,
      localDb.catalog_sanitario_fonte_cobertura_campos_v2,
    ],
    async () => {
      const current = await readExecutableAgenda();
      if (current.execution_evento_id)
        return { eventId: current.execution_evento_id, created: false };
      await assertParticipantsAvailableForExecution();
      const currentWarnings = [
        ...(await assertProtocolAuthorization(current)),
        ...(await assertProductApproval(current)),
        ...(await recheckClassScheme(current)),
      ];
      // Event, detail and queued operation share this payload until persistence.
      if (productTechnicalSnapshot) records.payload.product.productClass = productTechnicalSnapshot.productClassLinks?.[0]?.classKey ?? null;
      records.payload.catalog_review_warnings = currentWarnings;
      records.payload.warnings = mergeCatalogReviewNotices(
        currentWarnings,
        records.payload.warnings,
      );

      if (progressive && localDb === defaultDb) {
        input.assertCurrentContext?.();
        Object.assign(records.payload, await allocateSanitarySequenceV3(input.fazendaId, input.agendaId, sync?.clientId ?? "local"));
      }
      await localDb.event_eventos.add(records.event);
      await localDb.event_eventos_sanitario.add(
        progressive
          ? {
              ...records.detail,
              carencia_carne_dias: null,
              carencia_leite_dias: null,
              carencia_carne_ate: null,
              carencia_leite_ate: null,
            }
          : records.detail,
      );
      await localDb.event_eventos_animais.bulkAdd(records.eventAnimals);
      await persistExecutionEffects();
      await persistLegacyCompletion();
      await assertNeonatalContext();
      return { eventId: records.event.id, created: true };
    },
  );

  return {
    eventId: committed.eventId,
    agendaId: agenda.id,
    clientOpId: input.clientOpId,
    agendaStatus: progressive ? "open" : "executed",
    createsEvent: true,
    createsStockMovement:
      !progressive && committed.created && Boolean(records.movement),
    createsActiveWithdrawal:
      !progressive &&
      (committed.created
        ? withdrawal.createsActiveWithdrawal
        : withdrawalResolution(
            (await localDb.event_eventos_sanitario.get(committed.eventId))
              ?.produto_snapshot as ExecutedProductTechnicalSnapshotV2 | null,
          ).createsActiveWithdrawal),
  };
}

export async function executeSanitaryAgendaBatchV2(
  inputs: ExecuteSanitaryAgendaInputV2[],
  executeItem: (
    input: ExecuteSanitaryAgendaInputV2,
  ) => Promise<ExecuteSanitaryAgendaResultV2> = executeSanitaryAgendaV2,
): Promise<SanitaryAgendaBatchResultV2> {
  const items: SanitaryAgendaBatchItemResultV2[] = [];
  let executionInterrupted = false;

  for (const input of inputs) {
    if (executionInterrupted) {
      items.push({
        agendaId: input.agendaId,
        clientOpId: input.clientOpId,
        status: "NAO_EXECUTADO",
        retryAvailable: true,
      });
      continue;
    }

    try {
      const result = await executeItem(input);
      items.push({
        agendaId: input.agendaId,
        clientOpId: input.clientOpId,
        status: "EXECUTADO",
        retryAvailable: false,
        result,
      });
    } catch (error) {
      executionInterrupted = true;
      items.push({
        agendaId: input.agendaId,
        clientOpId: input.clientOpId,
        status: "FALHOU",
        retryAvailable: true,
        errorMessage:
          error instanceof Error ? error.message : "Falha desconhecida",
      });
    }
  }

  return {
    items,
    executedCount: items.filter((item) => item.status === "EXECUTADO").length,
    failedCount: items.filter((item) => item.status === "FALHOU").length,
    notExecutedCount: items.filter((item) => item.status === "NAO_EXECUTADO")
      .length,
    retryAvailableCount: items.filter((item) => item.retryAvailable).length,
  };
}
