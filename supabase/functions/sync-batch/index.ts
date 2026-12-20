import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { executeLotPastureV1, isLotPastureV1Operation } from "./lot-pasture-v1.ts";
import { executeReproductionCommandV1, isReproductionCommandV1 } from "./reproduction-command-v1.ts";
import { executeCalfJourneyV1, isCalfJourneyV1 } from "./calf-journey-v1.ts";
import { executeProtocolAdoptionV1, isProtocolAdoptionV1 } from "./protocol-adoption-v1.ts";
import {
  buildInternalErrorResult,
  buildMutationMatch,
  inferAgendaSourceTaskIdForEventInsert,
  isPersistedOperationReplay,
  isGenericAnimalMovementEvent,
  isUnappliedLotUpdate,
  normalizeDbError,
  resolveOperationPrimaryKey,
  type Operation,
  prevalidateAntiTeleport,
  readLinkedReproductionType,
  readReproductionPayload,
  sameSanitarioInventoryMovement,
  validateStateExpectedRevision,
  validateSanitarioAgendaClosurePush,
  validateSanitarioInventoryMovementRecord,
  validateSanitarioInventoryMovementSource,
} from "./rules.ts";
import { resolveEventFeatureFlags } from "./flags.ts";
import { validateAnimalTaxonomyFactsOperation } from "./taxonomy.ts";
import {
  executeSanitarioSyncV2Operation,
  isSanitarioSyncV2Operation,
  sanitarioSyncV2DependencyBlocked,
  sanitarioSyncV2EnvelopeRejected,
  type SanitarioSyncV2Gate,
  type SanitarioSyncV2Operation,
  validateSanitarioSyncV2Envelope,
  validateSanitaryCorrectionSourceConsistency,
} from "./sanitario-v2.ts";
import {
  validateSanitaryProductEvidenceCatalog,
  validateSanitaryProductEvidenceShape,
} from "./sanitary-product-evidence.ts";
import { normalizeTableMutationRecord } from "../_shared/mutationRecord.ts";
import {
  isSanitarioInventoryMovementOperation,
  resolveSanitarioInventoryFactualDependency,
} from "./inventory-dependency.ts";
import {
  findSyncedReproductionDetailForEvent,
  isAppliedResult,
  isBirthAgendaOperation,
  isBirthCalfOperation,
  isSyncedReproductionDetailOperation,
  readAgendaBirthEventId,
  readBirthEventId,
  resolveReproductionDiagnosisDependency,
  sameReproductionDiagnosisRecord,
  validateOptionalReproductionEpisode,
  validatePregnancyDiagnosis,
  validateReproductionCorrection,
} from "./reproduction-diagnosis.ts";
import {
  type CommercialPurchaseOperation,
  executeCommercialPurchaseOperation,
  isCommercialPurchaseOperation,
} from "./commercial-purchase.ts";
import {
  type CommercialOperationV2,
  executeCommercialOperationV2,
  isCommercialOperationV2,
} from "./commercial-operation-v2.ts";
import {
  executeMovementV1,
  isMovementV1Operation,
  type MovementV1,
} from "./movement-v1.ts";
import {
  executeObitoAgenda,
  isObitoAgendaOperation,
  type ObitoAgendaOperation,
} from "./obito-agenda.ts";
import { isGenericSanitaryInventoryMovement, isLegacyOperation } from "./operation-routing.ts";
import { executeAnimalWithdrawal, executeSocietyClosure } from "./animal-withdrawal.ts";
import { executeAnimalDeath } from "./animal-death.ts";

const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:8080",
  "http://localhost:3000",
  Deno.env.get("APP_ORIGIN") || "",
];

function isAllowedDevOrigin(origin: string) {
  return /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
}

function getCorsHeaders(origin: string | null) {
  let allowOrigin = allowedOrigins[0];
  if (origin) {
    if (
      allowedOrigins.includes(origin) ||
      origin.endsWith(".vercel.app") ||
      isAllowedDevOrigin(origin)
    ) {
      allowOrigin = origin;
    }
  }
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
  };
}

function withTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs: number,
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error("SANITARIO_RPC_TIMEOUT")),
      timeoutMs,
    );
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  });
}

// fallow-ignore-next-line code-duplication -- handler-shell overlap with telemetry-ingest is inherited; domain bodies are unrelated.
Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  const corsHeaders = getCorsHeaders(origin);

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    console.log("[sync-batch] Request received");

    // Validate and extract JWT from Authorization header
    const authHeader = req.headers.get("Authorization");
    console.log("[sync-batch] Authorization header present:", !!authHeader);

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      console.error("[sync-batch] Missing or invalid Authorization header");
      return new Response(
        JSON.stringify({ error: "Unauthorized - missing JWT" }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const jwt = authHeader.slice("Bearer ".length).trim();
    console.log("[sync-batch] JWT extracted, length:", jwt.length);

    if (!jwt) {
      return new Response(
        JSON.stringify({ error: "Unauthorized - invalid JWT" }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // Validate JWT signature and claims against GoTrue.
    const authClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      },
    );

    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser(jwt);

    if (authError || !user) {
      console.error("[sync-batch] JWT validation failed:", authError?.message);
      return new Response(
        JSON.stringify({ error: "Unauthorized - invalid JWT" }),
        {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    const user_id = user.id;
    console.log(`[sync-batch] JWT validated for user ${user_id}`);

    // Create user-scoped client with JWT (RLS enforced by user context).
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      {
        global: {
          headers: { Authorization: `Bearer ${jwt}` },
        },
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      },
    );

    console.log("[sync-batch] Supabase client created");

    const {
      client_id,
      fazenda_id,
      client_tx_id,
      ops: rawOps,
    } = await req.json();
    const ops: Array<
      | Operation
      | SanitarioSyncV2Operation
      | CommercialPurchaseOperation
      | CommercialOperationV2
      | MovementV1
      | ObitoAgendaOperation
    > = Array.isArray(rawOps) ? rawOps : [];
    console.log(
      `[sync-batch] Processing TX ${client_tx_id} for farm ${fazenda_id}`,
    );

    const hasSanitarioSyncV2Operations = ops.some(isSanitarioSyncV2Operation);
    const sanitarioEnvelopeIssue = hasSanitarioSyncV2Operations
      ? validateSanitarioSyncV2Envelope({
          fazendaId: fazenda_id,
          clientId: client_id,
          clientTxId: client_tx_id,
        })
      : null;
    if (sanitarioEnvelopeIssue) {
      return new Response(
        JSON.stringify({
          client_tx_id,
          results: ops.map((op) =>
            isSanitarioSyncV2Operation(op)
              ? sanitarioSyncV2EnvelopeRejected(op, sanitarioEnvelopeIssue)
              : {
                  op_id: op.client_op_id,
                  status: "REJECTED",
                  reason_code: sanitarioEnvelopeIssue,
                },
          ),
        }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    // P0: Verify user has membership in this fazenda (using user client)
    const { data: membership, error: membershipError } = await supabase
      .from("user_fazendas")
      .select("role")
      .eq("user_id", user_id)
      .eq("fazenda_id", fazenda_id)
      .is("deleted_at", null)
      .maybeSingle();

    if (membershipError || !membership) {
      console.error(
        `[sync-batch] User ${user_id} has no membership in farm ${fazenda_id}`,
      );
      return new Response(
        JSON.stringify({ error: "Forbidden - no access to this farm" }),
        {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        },
      );
    }

    console.log(`[sync-batch] User has role: ${membership.role}`);

    const supportedFields = (record: Record<string, unknown>, fields: string[]) =>
      Object.keys(record).every((key) => [...fields, "fazenda_id", "client_id", "client_op_id", "client_tx_id", "client_recorded_at"].includes(key));
    const deathLegacy = ops.filter(isLegacyOperation);
    const deathEvents = deathLegacy.filter((op) =>
      op.table === "eventos" && op.action === "INSERT" && op.record?.dominio === "obito");
    const deathStates = deathLegacy.filter((op) =>
      op.table === "animais" && op.action === "UPDATE" && op.record?.status === "morto");
    const deathAgendas = ops.filter(isObitoAgendaOperation);
    const deathSanitary = ops.filter(isSanitarioSyncV2Operation).filter((op) => op.command === "death_participant");
    const deathEvent = deathEvents[0];
    const deathState = deathStates[0];
    const deathBundle = deathEvents.length === 1 && deathStates.length === 1 &&
      deathLegacy.length === 2 && ops.length === 2 + deathAgendas.length + deathSanitary.length &&
      deathEvent.record.animal_id === deathState.record.id &&
      supportedFields(deathEvent.record, ["id", "dominio", "occurred_at", "animal_id", "lote_id", "source_task_id", "source_tx_id", "source_client_op_id", "corrige_evento_id", "sanitario_caso_id", "observacoes", "payload"]) &&
      supportedFields(deathState.record, ["id", "status", "data_saida", "lote_id"]) &&
      (deathState.record.lote_id === null || deathState.record.lote_id === undefined) &&
      deathAgendas.every((op) => op.animal_id === deathState.record.id &&
        op.death_event_id === deathEvent.record.id && op.fazenda_id === fazenda_id);
    const withdrawalAnimals = deathLegacy.filter((op) =>
      op.table === "animais" && op.action === "UPDATE" && op.record?.status === "retirado");
    const withdrawalLinks = deathLegacy.filter((op) =>
      op.table === "sociedade_animais" && op.action === "UPDATE" && op.record?.status === "encerrado");
    const ambiguousWithdrawal = withdrawalLinks.some((op) => {
      if (!["retirada_sociedade", "encerramento_sociedade"].includes(String(op.record.motivo_saida))) return false;
      const payload = op.record.payload;
      return !payload || typeof payload !== "object" || Array.isArray(payload) ||
        typeof (payload as Record<string, unknown>).physicalRemoval !== "boolean";
    });
    const markedWithdrawal = withdrawalLinks.some((op) => {
      const payload = op.record.payload;
      return payload && typeof payload === "object" && !Array.isArray(payload) &&
        (payload as Record<string, unknown>).physicalRemoval === true;
    });
    const withdrawalSocieties = deathLegacy.filter((op) =>
      op.table === "sociedades_pecuarias" && op.action === "UPDATE" && op.record?.status === "encerrada");
    const withdrawalSociety = withdrawalSocieties[0];
    const withdrawalPairs = withdrawalAnimals.map((animal) => {
      const payload = animal.record.payload;
      const linkId = payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>).sociedadeAnimalId : undefined;
      const link = withdrawalLinks.find((item) =>
        item.record.id === linkId || (withdrawalAnimals.length === 1 && withdrawalLinks.length === 1));
      return { animal, link };
    });
    const withdrawalAdditionalLinks = withdrawalLinks.filter((link) =>
      !withdrawalPairs.some((pair) => pair.link?.client_op_id === link.client_op_id));
    const withdrawalBatch = withdrawalAnimals.length > 0 &&
      withdrawalAnimals.length <= withdrawalLinks.length && withdrawalSocieties.length <= 1 &&
      (withdrawalAdditionalLinks.length === 0 || !!withdrawalSociety) &&
      (!withdrawalSociety || supportedFields(withdrawalSociety.record, ["id", "status", "data_fim"])) &&
      ops.length === withdrawalAnimals.length + withdrawalLinks.length + withdrawalSocieties.length &&
      new Set(withdrawalPairs.map(({ link }) => link?.record.id)).size === withdrawalAnimals.length &&
      withdrawalAdditionalLinks.every((link) => supportedFields(link.record, ["id", "status", "data_saida", "motivo_saida", "payload"]) && link.record.data_saida === withdrawalSociety?.record.data_fim && link.record.motivo_saida === "encerramento_sociedade") &&
      withdrawalPairs.every(({ animal, link }) => link &&
        supportedFields(animal.record, ["id", "status", "data_saida", "lote_id", "payload"]) &&
        supportedFields(link.record, ["id", "status", "data_saida", "motivo_saida", "payload"]) &&
        !!link.record.payload && typeof link.record.payload === "object" && !Array.isArray(link.record.payload) &&
        (link.record.payload as Record<string, unknown>).physicalRemoval === true &&
        animal.record.data_saida === link.record.data_saida &&
        (!withdrawalSociety || animal.record.data_saida === withdrawalSociety.record.data_fim) &&
        (animal.record.lote_id === null || animal.record.lote_id === undefined));
    const hasSanitarioInventoryMovements = ops.some(isGenericSanitaryInventoryMovement);
    const serviceRoleKey =
      hasSanitarioSyncV2Operations || hasSanitarioInventoryMovements || ops.some(isObitoAgendaOperation) || withdrawalBatch || deathBundle || withdrawalSocieties.length > 0
        ? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
        : null;
    const serviceSupabase = serviceRoleKey
      ? createClient(Deno.env.get("SUPABASE_URL") ?? "", serviceRoleKey, {
          auth: {
            autoRefreshToken: false,
            persistSession: false,
          },
        })
      : null;

    if (deathBundle && deathEvent && deathState) {
      const results = serviceSupabase
        ? await executeAnimalDeath(serviceSupabase, deathEvent, deathState, deathAgendas, deathSanitary, {
            farmId: fazenda_id, clientId: client_id, clientTxId: client_tx_id, actorUserId: user_id,
          })
        : ops.map((op) => ({ op_id: op.client_op_id, status: "RETRYABLE", reason_code: "DEATH_SERVICE_UNAVAILABLE" }));
      return new Response(JSON.stringify({ client_tx_id, results }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (deathStates.length > 0 || deathEvents.length > 0) {
      return new Response(JSON.stringify({ client_tx_id, results: ops.map((op) => ({
        op_id: op.client_op_id, status: "RETRYABLE", reason_code: "DEATH_ATOMIC_GROUP_REQUIRED",
      })) }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (ambiguousWithdrawal) {
      return new Response(JSON.stringify({ client_tx_id, results: ops.map((op) => ({
        op_id: op.client_op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED",
      })) }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (withdrawalLinks.some(link => link.record.motivo_saida === "encerramento_sociedade") && withdrawalSocieties.length === 0) {
      return new Response(JSON.stringify({ client_tx_id, results: ops.map(op => ({
        op_id: op.client_op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED",
      })) }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (withdrawalAnimals.length > 0 || markedWithdrawal) {
      if (!withdrawalBatch || !serviceSupabase) {
        return new Response(JSON.stringify({ client_tx_id, results: ops.map((op) => ({
          op_id: op.client_op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_ATOMIC_GROUP_REQUIRED",
        })) }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const pairs = withdrawalPairs.map(({ animal, link }) => ({ animal, link: link! }));
      const results = await executeAnimalWithdrawal(serviceSupabase, pairs, {
        farmId: fazenda_id, clientId: client_id, clientTxId: client_tx_id, actorUserId: user_id,
      }, withdrawalSociety, withdrawalAdditionalLinks);
      return new Response(JSON.stringify({ client_tx_id, results }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (withdrawalSocieties.length > 0) {
      const valid = withdrawalSocieties.length === 1 && ops.length === 1 + withdrawalLinks.length &&
        supportedFields(withdrawalSociety.record, ["id", "status", "data_fim"]) &&
        withdrawalLinks.every(link => supportedFields(link.record, ["id", "status", "data_saida", "motivo_saida", "payload"]) &&
          link.record.motivo_saida === "encerramento_sociedade" && link.record.data_saida === withdrawalSociety.record.data_fim &&
          !!link.record.payload && typeof link.record.payload === "object" && !Array.isArray(link.record.payload) &&
          (link.record.payload as Record<string, unknown>).physicalRemoval === false);
      const results = valid && serviceSupabase
        ? await executeSocietyClosure(serviceSupabase, withdrawalSociety, withdrawalLinks, { farmId: fazenda_id, clientId: client_id, clientTxId: client_tx_id, actorUserId: user_id })
        : ops.map(op => ({ op_id: op.client_op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" }));
      return new Response(JSON.stringify({ client_tx_id, results }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const { data: fazendaConfig, error: fazendaConfigError } = await supabase
      .from("fazendas")
      .select("metadata")
      .eq("id", fazenda_id)
      .maybeSingle();

    if (fazendaConfigError) {
      console.warn(
        `[sync-batch] Could not load fazenda.metadata for ${fazenda_id}. Falling back to strict defaults.`,
        fazendaConfigError.message,
      );
    }

    const featureFlags = resolveEventFeatureFlags(fazendaConfig?.metadata);
    console.log(
      `[sync-batch] Feature flags strict_rules_enabled=${featureFlags.strictRulesEnabled} strict_anti_teleporte=${featureFlags.strictAntiTeleport}`,
    );

    const legacyOps = ops.filter(isLegacyOperation);
    if (featureFlags.strictAntiTeleport) {
      const anti = prevalidateAntiTeleport(legacyOps);
      if (!anti.ok) {
        // Abort entire batch (atomicity: reject all ops if anti-teleport fails)
        return new Response(
          JSON.stringify({
            results: ops.map((o) => ({
              op_id: o.client_op_id,
              status: "REJECTED",
              reason_code: anti.reason_code,
              reason_message: anti.reason_message,
            })),
          }),
          {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 200,
          },
        );
      }
    } else {
      console.warn(
        `[sync-batch] strict_anti_teleporte disabled for farm ${fazenda_id} - skipping anti-teleport prevalidation`,
      );
    }

    // P0: Ready to process operations (user authenticated + authorized)
    // Define security boundaries
    const BLOCKED_TABLES = new Set([
      "user_fazendas", // Membership only via security definer RPC
      "user_profiles", // Self-only via RLS
      "user_settings", // Self-only via RLS
    ]);

    const TABLES_WITH_FAZENDA = new Set([
      "animais",
      "lotes",
      "pastos",
      "agenda_itens",
      "eventos",
      "contrapartes",
      "protocolos_sanitarios",
      "protocolos_sanitarios_itens",
      "fazenda_sanidade_config",
      "sanitario_casos",
      "insumos",
      "insumo_apresentacoes",
      "insumo_lotes",
      "insumo_movimentacoes",
      "eventos_sanitario",
      "eventos_pesagem",
      "eventos_nutricao",
      "eventos_movimentacao",
      "eventos_reproducao",
      "eventos_financeiro",
      "eventos_ecc",
      "eventos_comercial",
      "finance_categories",
      "finance_transactions",
      "sociedades_pecuarias",
      "sociedade_animais",
      "sanitario_agenda_v2",
      "sanitario_agenda_animais_v2",
      "sanitario_agenda_closures_v2",
    ]);

    const results = [];
    const recomputeTablesTouched = new Set<string>();

    for (const rawOp of ops) {
      try {
        if (isCalfJourneyV1(rawOp)) {
          results.push(await executeCalfJourneyV1(supabase, rawOp, { fazendaId: fazenda_id, clientTxId: client_tx_id }));
          continue;
        }
        if (isProtocolAdoptionV1(rawOp)) {
          results.push(await executeProtocolAdoptionV1(supabase, rawOp, { fazendaId: fazenda_id, clientTxId: client_tx_id }));
          continue;
        }
        if (isObitoAgendaOperation(rawOp)) {
          results.push(serviceSupabase
            ? await executeObitoAgenda(serviceSupabase, rawOp, {
                actorUserId: user_id, fazendaId: fazenda_id, clientId: client_id, clientTxId: client_tx_id,
              })
            : { op_id: rawOp.client_op_id, status: "RETRYABLE", retryable: true, reason_code: "OBITO_AGENDA_SERVICE_UNAVAILABLE" });
          continue;
        }
        if (isReproductionCommandV1(rawOp)) {
          results.push(await executeReproductionCommandV1(supabase, rawOp, { fazendaId: fazenda_id, clientTxId: client_tx_id }));
          continue;
        }
        if (isLotPastureV1Operation(rawOp)) {
          results.push(await executeLotPastureV1(supabase, rawOp, { fazendaId: fazenda_id, clientTxId: client_tx_id }));
          continue;
        }
        if (isMovementV1Operation(rawOp)) {
          results.push(
            await executeMovementV1(supabase, rawOp, {
              fazendaId: fazenda_id,
              clientTxId: client_tx_id,
            }),
          );
          continue;
        }
        if (isCommercialOperationV2(rawOp)) {
          results.push(
            await executeCommercialOperationV2(supabase, rawOp, {
              fazendaId: fazenda_id,
              clientTxId: client_tx_id,
            }),
          );
          continue;
        }
        if (isCommercialPurchaseOperation(rawOp)) {
          results.push(
            await executeCommercialPurchaseOperation(supabase, rawOp, {
              fazendaId: fazenda_id,
              clientTxId: client_tx_id,
            }),
          );
          continue;
        }
        if (isSanitarioSyncV2Operation(rawOp)) {
          if (!serviceSupabase) {
            results.push(sanitarioSyncV2DependencyBlocked(rawOp));
            continue;
          }

          const sanitarioResult = await executeSanitarioSyncV2Operation(
            rawOp,
            {
              actorUserId: user_id,
              fazendaId: fazenda_id,
              clientId: client_id,
              clientTxId: client_tx_id,
              membershipRole: membership.role,
            },
            {
              loadGate: async (trustedFazendaId) => {
                const { data, error } = await serviceSupabase
                  .from("sanitario_sync_v2_gates")
                  .select(
                    "enabled, minimum_contract_version, maximum_contract_version, allowed_user_ids, allowed_client_ids, rollout_percentage, valid_from, valid_until, foundation_state",
                  )
                  .eq("fazenda_id", trustedFazendaId)
                  .maybeSingle();
                return {
                  data: data as SanitarioSyncV2Gate | null,
                  error,
                };
              },
              validateProductEvidence: async (operation, trustedFazendaId) => {
                const shapeIssue = validateSanitaryProductEvidenceShape({
                  event: operation.payload.event as unknown as Record<
                    string,
                    unknown
                  >,
                  detail: operation.payload.detail as unknown as Record<
                    string,
                    unknown
                  >,
                  eventAnimals: operation.payload.event_animals,
                });
                if (shapeIssue) return { reasonCode: shapeIssue, error: null };
                const correctionPayload = operation.payload.event.payload
                  ?.sanitary_correction as Record<string, unknown> | undefined;
                const validatesTechnicalCorrection =
                  operation.payload.event.natureza === "correction" &&
                  correctionPayload?.technical_correction === true;
                if (operation.payload.event.natureza === "correction") {
                  const correctedEventId = operation.payload.event
                    .corrige_evento_id as string;
                  const [
                    { data: sourceEvent, error: sourceEventError },
                    { data: sourceDetail, error: sourceDetailError },
                    { data: sourceAnimals, error: sourceAnimalsError },
                  ] = await Promise.all([
                    serviceSupabase
                      .from("eventos")
                      .select("id, animal_id, lote_id, payload")
                      .eq("fazenda_id", trustedFazendaId)
                      .eq("id", correctedEventId)
                      .is("deleted_at", null)
                      .maybeSingle(),
                    serviceSupabase
                      .from("eventos_sanitario")
                      .select(
                        "tipo, produto_sanitario_v2_id, insumo_id, estoque_lote_id, produto_nome_snapshot, produto_snapshot, estoque_lote_codigo_snapshot, lote_fabricante, validade_produto, dose_quantidade, dose_unidade, via_aplicacao, responsavel_nome, responsavel_tipo, custo_unitario_snapshot, custo_total_snapshot",
                      )
                      .eq("fazenda_id", trustedFazendaId)
                      .eq("evento_id", correctedEventId)
                      .is("deleted_at", null)
                      .maybeSingle(),
                    serviceSupabase
                      .from("eventos_animais")
                      .select("animal_id")
                      .eq("fazenda_id", trustedFazendaId)
                      .eq("evento_id", correctedEventId),
                  ]);
                  const sourceError =
                    sourceEventError ?? sourceDetailError ?? sourceAnimalsError;
                  if (sourceError) {
                    return { reasonCode: null, error: sourceError };
                  }
                  const sourceIssue =
                    validateSanitaryCorrectionSourceConsistency({
                      operation,
                      sourceEvent: sourceEvent as Record<
                        string,
                        unknown
                      > | null,
                      sourceDetail: sourceDetail as Record<
                        string,
                        unknown
                      > | null,
                      sourceAnimalIds: (sourceAnimals ?? []).map((entry) =>
                        String((entry as Record<string, unknown>).animal_id),
                      ),
                    });
                  if (sourceIssue) {
                    return { reasonCode: sourceIssue, error: null };
                  }
                }
                if (
                  (operation.payload.event.natureza !== "primary_execution" &&
                    !validatesTechnicalCorrection) ||
                  !operation.payload.detail.produto_sanitario_v2_id
                )
                  return { reasonCode: null, error: null };

                const { data: replay, error: replayError } =
                  await serviceSupabase
                    .from("sanitario_sync_v2_operations")
                    .select("id")
                    .eq("fazenda_id", trustedFazendaId)
                    .eq("operation_kind", "factual_core")
                    .or(
                      `client_op_id.eq.${operation.client_op_id},domain_op_id.eq.${operation.domain_op_id}`,
                    )
                    .limit(1)
                    .maybeSingle();
                if (replayError) {
                  return { reasonCode: null, error: replayError };
                }
                if (replay) return { reasonCode: null, error: null };

                const snapshot = operation.payload.detail
                  .produto_snapshot as Record<string, unknown>;
                const evidence = Array.isArray(snapshot.fieldEvidence)
                  ? snapshot.fieldEvidence
                  : [];
                const covered = evidence.filter(
                  (entry) =>
                    typeof entry === "object" &&
                    entry !== null &&
                    (entry as Record<string, unknown>).coverageStatus ===
                      "covers",
                ) as Record<string, unknown>[];
                const withdrawalSnapshot = snapshot.withdrawalSnapshot as
                  | Record<string, unknown>
                  | undefined;
                const withdrawalResults = Array.isArray(
                  withdrawalSnapshot?.results,
                )
                  ? (withdrawalSnapshot.results.filter((entry) => {
                      const state = (entry as Record<string, unknown>)?.state;
                      return (
                        typeof entry === "object" &&
                        entry !== null &&
                        [
                          "calculated",
                          "explicit_absence",
                          "not_permitted",
                        ].includes(String(state))
                      );
                    }) as Record<string, unknown>[])
                  : [];
                const sourceIds = [
                  ...new Set(
                    [...covered, ...withdrawalResults]
                      .map(
                        (entry) =>
                          (entry.sourceRef as Record<string, unknown> | null)
                            ?.id,
                      )
                      .filter((id): id is string => typeof id === "string"),
                  ),
                ];
                const coverageIds = [
                  ...new Set(
                    [...covered, ...withdrawalResults]
                      .map((entry) => entry.sourceCoverageId)
                      .filter((id): id is string => typeof id === "string"),
                  ),
                ];
                const doseRuleIds = [
                  ...new Set(
                    covered
                      .map(
                        (entry) =>
                          (
                            entry.technicalValue as Record<
                              string,
                              unknown
                            > | null
                          )?.doseRuleId,
                      )
                      .filter((id): id is string => typeof id === "string"),
                  ),
                ];
                const authorizationIds = [
                  ...new Set(
                    covered
                      .map(
                        (entry) =>
                          (
                            entry.technicalValue as Record<
                              string,
                              unknown
                            > | null
                          )?.authorizationId,
                      )
                      .filter((id): id is string => typeof id === "string"),
                  ),
                ];
                const withdrawalRuleIds = [
                  ...new Set(
                    withdrawalResults
                      .map((entry) => entry.ruleId)
                      .filter((id): id is string => typeof id === "string"),
                  ),
                ];
                const animalIds = operation.payload.event_animals.map(
                  (entry) => entry.animal_id,
                );
                const productId =
                  operation.payload.detail.produto_sanitario_v2_id;
                const empty = Promise.resolve({ data: [], error: null });
                const [
                  productClassLinksResult,
                  productClassesResult,
                  productResult,
                  sourcesResult,
                  coveragesResult,
                  linksResult,
                  doseRulesResult,
                  withdrawalRulesResult,
                  withdrawalRuleSourcesResult,
                  authorizationsResult,
                  animalsResult,
                ] = await Promise.all([
                  serviceSupabase.from("sanitario_produto_class_links_v2").select("*").eq("product_id", productId),
                  serviceSupabase.from("sanitario_product_classes_v2").select("*").eq("scope", "global"),
                  serviceSupabase
                    .from("sanitario_produtos_v2")
                    .select("*")
                    .eq("id", productId)
                    .maybeSingle(),
                  sourceIds.length
                    ? serviceSupabase
                        .from("sanitario_fontes_tecnicas_v2")
                        .select("*")
                        .in("id", sourceIds)
                    : empty,
                  coverageIds.length
                    ? serviceSupabase
                        .from("sanitario_fonte_cobertura_campos_v2")
                        .select("*")
                        .in("id", coverageIds)
                    : empty,
                  sourceIds.length
                    ? serviceSupabase
                        .from("sanitario_produto_fontes_v2")
                        .select("*")
                        .eq("product_id", productId)
                        .in("source_id", sourceIds)
                    : empty,
                  doseRuleIds.length
                    ? serviceSupabase
                        .from("sanitario_produto_dose_rules_v2")
                        .select("*")
                        .in("id", doseRuleIds)
                    : empty,
                  withdrawalRuleIds.length
                    ? serviceSupabase
                        .from("sanitario_produto_carencia_rules_v2")
                        .select("*")
                        .in("id", withdrawalRuleIds)
                    : empty,
                  withdrawalRuleIds.length
                    ? serviceSupabase
                        .from("sanitario_produto_carencia_fontes_v2")
                        .select("*")
                        .in("withdrawal_rule_id", withdrawalRuleIds)
                    : empty,
                  authorizationIds.length
                    ? serviceSupabase
                        .from("sanitario_produto_especie_autorizacao_v2")
                        .select("*")
                        .in("id", authorizationIds)
                    : empty,
                  serviceSupabase
                    .from("animais")
                    .select("id, fazenda_id, especie")
                    .eq("fazenda_id", trustedFazendaId)
                    .in("id", animalIds),
                ]);
                const lookupError = [
                  productClassLinksResult,
                  productClassesResult,
                  productResult,
                  sourcesResult,
                  coveragesResult,
                  linksResult,
                  doseRulesResult,
                  withdrawalRulesResult,
                  withdrawalRuleSourcesResult,
                  authorizationsResult,
                  animalsResult,
                ]
                  .map((result) => result.error)
                  .find(Boolean);
                if (lookupError) {
                  return { reasonCode: null, error: lookupError };
                }
                return {
                  reasonCode: validateSanitaryProductEvidenceCatalog(
                    snapshot,
                    trustedFazendaId,
                    {
                      productClassLinks: productClassLinksResult.data ?? [],
                      productClasses: productClassesResult.data ?? [],
                      product: productResult.data as Record<
                        string,
                        unknown
                      > | null,
                      sources: (sourcesResult.data ?? []) as Record<
                        string,
                        unknown
                      >[],
                      coverages: (coveragesResult.data ?? []) as Record<
                        string,
                        unknown
                      >[],
                      productSources: (linksResult.data ?? []) as Record<
                        string,
                        unknown
                      >[],
                      doseRules: (doseRulesResult.data ?? []) as Record<
                        string,
                        unknown
                      >[],
                      withdrawalRules: (withdrawalRulesResult.data ??
                        []) as Record<string, unknown>[],
                      withdrawalRuleSources:
                        (withdrawalRuleSourcesResult.data ?? []) as Record<
                          string,
                          unknown
                        >[],
                      speciesAuthorizations: (authorizationsResult.data ??
                        []) as Record<string, unknown>[],
                      animals: (animalsResult.data ?? []) as Record<
                        string,
                        unknown
                      >[],
                    },
                    operation.payload.event as unknown as Record<
                      string,
                      unknown
                    >,
                  ),
                  error: null,
                };
              },
              callRpc: async ({ functionName, args }) => {
                return await withTimeout(
                  serviceSupabase.rpc(functionName, args),
                  12_000,
                );
              },
            },
          );
          results.push(sanitarioResult);
          continue;
        }

        const op = rawOp as Operation;
        // P0: Block sensitive tables
        if (BLOCKED_TABLES.has(op.table)) {
          console.warn(`[sync-batch] Blocked table: ${op.table}`);
          results.push({
            op_id: op.client_op_id,
            status: "REJECTED",
            reason_code: "SECURITY_BLOCKED_TABLE",
            reason_message: `Table ${op.table} cannot be modified via sync`,
          });
          continue;
        }

        // P0: Force tenant consistency (server is authoritative)
        const record = normalizeTableMutationRecord(
          op.table,
          { ...op.record },
          TABLES_WITH_FAZENDA.has(op.table) ? fazenda_id : undefined,
        );
        if (TABLES_WITH_FAZENDA.has(op.table)) {
          record.fazenda_id = fazenda_id; // Always use request fazenda_id
        }

        // Classify by factual subject, not lot endpoints (also used by Lote→Pasto).
        // Scan the complete batch so a rejected or later parent cannot hide its detail.
        let genericAnimalMovement = isGenericAnimalMovementEvent({
          ...op,
          record,
        });
        if (op.action === "INSERT" && op.table === "eventos_movimentacao") {
          genericAnimalMovement = legacyOps
            .filter(isGenericAnimalMovementEvent)
            .some((parent) => parent.record.id === record.evento_id);
          if (!genericAnimalMovement) {
            const parent = await supabase
              .from("eventos")
              .select("dominio,animal_id")
              .eq("id", record.evento_id)
              .eq("fazenda_id", fazenda_id)
              .maybeSingle();
            if (parent.error) throw parent.error;
            genericAnimalMovement =
              parent.data?.dominio === "movimentacao" &&
              parent.data?.animal_id != null;
          }
        }
        if (genericAnimalMovement) {
          results.push({
            op_id: op.client_op_id,
            status: "REJECTED",
            reason_code: "GENERIC_ANIMAL_MOVEMENT_WRITER_DISABLED",
            retryable: false,
          });
          continue;
        }

        const primaryKey = resolveOperationPrimaryKey({ ...op, record });
        let persistedOperation: Record<string, unknown> | null = null;
        if (primaryKey) {
          let replayQuery = supabase
            .from(op.table)
            .select("*")
            .eq(primaryKey.field, primaryKey.value);
          if (TABLES_WITH_FAZENDA.has(op.table)) {
            replayQuery = replayQuery.eq("fazenda_id", fazenda_id);
          }
          const { data: existingOperation, error: replayLookupError } =
            await replayQuery.maybeSingle();
          persistedOperation = existingOperation as Record<
            string,
            unknown
          > | null;

          if (replayLookupError) {
            results.push({
              op_id: op.client_op_id,
              status: "RETRYABLE",
              retryable: true,
              reason_code: "OPERATION_REPLAY_LOOKUP_FAILED",
              reason_message: replayLookupError.message,
            });
            continue;
          }

          if (
            existingOperation &&
            isPersistedOperationReplay(
              existingOperation as Record<string, unknown>,
              op,
              client_tx_id,
            )
          ) {
            results.push({ op_id: op.client_op_id, status: "APPLIED" });
            continue;
          }

          if (existingOperation && op.action === "INSERT") {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "OPERATION_IDENTITY_CONFLICT",
              reason_message:
                "Primary key already exists with different operation identity",
            });
            continue;
          }
        }

        const stateRevisionPolicy = validateStateExpectedRevision(op);
        if (!stateRevisionPolicy.ok) {
          results.push({
            op_id: op.client_op_id,
            status: "REJECTED",
            reason_code: stateRevisionPolicy.reason_code,
            reason_message:
              "State mutation requires the remote revision captured when the gesture was created",
          });
          continue;
        }
        if (stateRevisionPolicy.protected) {
          const currentRevision = persistedOperation?.revision;
          if (!persistedOperation) {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "STATE_TARGET_NOT_FOUND_OR_FORBIDDEN",
              reason_message:
                "State target was not found in the authenticated farm scope",
            });
            continue;
          }
          if (currentRevision !== stateRevisionPolicy.expected_revision) {
            results.push({
              op_id: op.client_op_id,
              status: "CONFLICT",
              retryable: false,
              reason_code: "STATE_REVISION_CONFLICT",
              reason_message: "State changed after the local snapshot was read",
              ...(typeof currentRevision === "number"
                ? { current_revision: currentRevision }
                : {}),
            });
            continue;
          }
          delete record.revision;
        }

        if (op.table === "finance_categories" && op.action === "INSERT") {
          const { data: existingCat, error: existingCatError } = await supabase
            .from("finance_categories")
            .select("id, slug, is_default, tipo, grupo, ativo")
            .eq("fazenda_id", fazenda_id)
            .eq("slug", record.slug)
            .maybeSingle();

          if (existingCatError) {
            results.push({
              op_id: op.client_op_id,
              status: "RETRYABLE",
              retryable: true,
              reason_code: "FINANCE_CATEGORY_LOOKUP_FAILED",
              reason_message: existingCatError.message,
            });
            continue;
          }

          if (existingCat) {
            const incomingId = record.id;
            const incomingIsDefault = record.is_default;

            // Se o slug já existe, validamos a colisão.
            // Se for a mesma categoria canônica default (mesmo ID e is_default=true)
            if (
              existingCat.id === incomingId &&
              existingCat.is_default === true &&
              incomingIsDefault === true
            ) {
              results.push({
                op_id: op.client_op_id,
                status: "APPLIED_ALTERED",
                altered: { dedup: "collision_noop" },
              });
              continue;
            }

            // Qualquer outra divergência de ID para o mesmo slug, ou se não for default
            results.push({
              op_id: op.client_op_id,
              status: "CONFLICT",
              reason_code: "finance_category_slug_already_exists",
              reason_message:
                "Categoria com o mesmo slug já existe com identidade ou contrato divergente.",
            });
            continue;
          }
        }

        const sanitaryMovementIssue = validateSanitarioInventoryMovementRecord(
          op,
          fazenda_id,
        );
        if (sanitaryMovementIssue) {
          results.push({
            op_id: op.client_op_id,
            client_op_id: op.client_op_id,
            domain_op_id:
              typeof op.record?.domain_op_id === "string"
                ? op.record.domain_op_id
                : undefined,
            status: "REJECTED",
            reason_code: sanitaryMovementIssue,
            reason_message:
              "Sanitary inventory movement failed conservative validation",
          });
          continue;
        }

        if (
          op.table === "insumo_movimentacoes" &&
          op.action === "INSERT" &&
          record.tipo === "consumo_sanitario"
        ) {
          const sourceEventId = String(record.source_evento_id);
          if (!serviceSupabase) {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "BLOCKED_DEPENDENCY",
              reason_code: "SANITARIO_INVENTORY_LEDGER_UNAVAILABLE",
              reason_message:
                "Sanitary factual ledger is unavailable for inventory validation",
            });
            continue;
          }

          const dependencyDecision =
            await resolveSanitarioInventoryFactualDependency({
              operations: ops.filter(
                (
                  candidate,
                ): candidate is Operation | SanitarioSyncV2Operation =>
                  !isObitoAgendaOperation(candidate) &&
                  !isCommercialPurchaseOperation(candidate) &&
                  !isCommercialOperationV2(candidate),
              ),
              processedResults: results,
              fazendaId: fazenda_id,
              sourceEventId,
              loadAppliedLedger: async (trustedFazendaId, trustedEventId) => {
                const { data, error } = await serviceSupabase
                  .from("sanitario_sync_v2_operations")
                  .select("id")
                  .eq("fazenda_id", trustedFazendaId)
                  .eq("operation_kind", "factual_core")
                  .eq("entity_id", trustedEventId)
                  .maybeSingle();
                if (error || !data) return { data, error };
                const factual = await serviceSupabase
                  .from("eventos")
                  .select("id")
                  .eq("id", trustedEventId)
                  .eq("fazenda_id", trustedFazendaId)
                  .eq("sanitario_sync_v2_nature", "primary_execution")
                  .eq("sanitario_v3_confirmation", "confirmed")
                  .not("source_sanitario_agenda_v2_id", "is", null)
                  .maybeSingle();
                return {
                  data: factual.data ? data : null,
                  error: factual.error,
                };
              },
            });
          if (dependencyDecision.status === "RETRYABLE") {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "RETRYABLE",
              retryable: true,
              reason_code: dependencyDecision.reason_code,
              reason_message: dependencyDecision.reason_message,
            });
            continue;
          }
          if (dependencyDecision.status === "REJECTED") {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "REJECTED",
              reason_code: dependencyDecision.reason_code,
              reason_message:
                "Inventory movement cannot retry a terminally rejected factual operation",
            });
            continue;
          }
          if (dependencyDecision.status === "BLOCKED_DEPENDENCY") {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "BLOCKED_DEPENDENCY",
              reason_code: dependencyDecision.reason_code,
              reason_message:
                "Inventory movement requires a confirmed factual execution ledger",
            });
            continue;
          }

          const [
            { data: sourceEvent, error: eventError },
            { data: sourceDetail, error: detailError },
          ] = await Promise.all([
            supabase
              .from("eventos")
              .select(
                "id, fazenda_id, dominio, sanitario_sync_v2_nature, payload, deleted_at",
              )
              .eq("id", sourceEventId)
              .eq("fazenda_id", fazenda_id)
              .maybeSingle(),
            supabase
              .from("eventos_sanitario")
              .select(
                "evento_id, fazenda_id, produto_sanitario_v2_id, insumo_id, estoque_lote_id, deleted_at",
              )
              .eq("evento_id", sourceEventId)
              .eq("fazenda_id", fazenda_id)
              .maybeSingle(),
          ]);
          if (eventError || detailError) {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "RETRYABLE",
              retryable: true,
              reason_code: "SANITARIO_INVENTORY_SOURCE_LOOKUP_FAILED",
              reason_message:
                eventError?.message ??
                detailError?.message ??
                "Sanitary inventory source lookup failed",
            });
            continue;
          }
          const sourceIssue = validateSanitarioInventoryMovementSource(
            record,
            sourceEvent as Record<string, unknown> | null,
            sourceDetail as Record<string, unknown> | null,
          );
          if (sourceIssue) {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "REJECTED",
              reason_code: sourceIssue,
              reason_message:
                "Sanitary inventory movement does not match its factual execution",
            });
            continue;
          }

          const [{ data: sourceSupply, error: supplyError }, { data: sourceLot, error: lotError }] =
            await Promise.all([
              supabase
                .from("insumos")
                .select("id, fazenda_id, tipo, ativo, sanitario_produto_v2_id, deleted_at")
                .eq("id", String(record.insumo_id))
                .eq("fazenda_id", fazenda_id)
                .limit(1)
                .maybeSingle(),
              supabase
                .from("insumo_lotes")
                .select("id, fazenda_id, insumo_id, status, saldo_atual_base, unidade_base, deleted_at")
                .eq("id", String(record.insumo_lote_id))
                .eq("fazenda_id", fazenda_id)
                .limit(1)
                .maybeSingle(),
            ]);
          if (supplyError || lotError) {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "RETRYABLE",
              retryable: true,
              reason_code: "SANITARIO_INVENTORY_IDENTITY_LOOKUP_FAILED",
              reason_message: supplyError?.message ?? lotError?.message ?? "Inventory identity lookup failed",
            });
            continue;
          }
          if (
            !sourceSupply ||
            sourceSupply.deleted_at ||
            sourceSupply.tipo !== "sanitario" ||
            sourceSupply.ativo !== true ||
            sourceSupply.sanitario_produto_v2_id !== sourceDetail?.produto_sanitario_v2_id ||
            !sourceLot ||
            sourceLot.deleted_at ||
            sourceLot.insumo_id !== sourceSupply.id ||
            sourceLot.status !== "ativo" ||
            sourceLot.unidade_base !== record.unidade_base
          ) {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "REJECTED",
              reason_code: "SANITARIO_INVENTORY_PRODUCT_LINK_MISMATCH",
              reason_message: "Inventory lot is not an active sanitary lot linked to the executed V2 product",
            });
            continue;
          }

          const [byClientOp, byDomainOp, byLogicalMovement] = await Promise.all(
            [
              supabase
                .from("insumo_movimentacoes")
                .select("*")
                .eq("fazenda_id", fazenda_id)
                .eq("client_op_id", op.client_op_id)
                .is("deleted_at", null)
                .maybeSingle(),
              supabase
                .from("insumo_movimentacoes")
                .select("*")
                .eq("fazenda_id", fazenda_id)
                .eq("domain_op_id", String(record.domain_op_id))
                .is("deleted_at", null)
                .maybeSingle(),
              supabase
                .from("insumo_movimentacoes")
                .select("*")
                .eq("fazenda_id", fazenda_id)
                .eq("source_evento_id", sourceEventId)
                .eq("insumo_lote_id", String(record.insumo_lote_id))
                .eq("tipo", "consumo_sanitario")
                .is("deleted_at", null)
                .maybeSingle(),
            ],
          );
          const existingError =
            byClientOp.error ?? byDomainOp.error ?? byLogicalMovement.error;
          if (existingError) {
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: "RETRYABLE",
              retryable: true,
              reason_code: "SANITARIO_INVENTORY_REPLAY_LOOKUP_FAILED",
              reason_message: existingError.message,
            });
            continue;
          }
          const existingMovements = [
            byClientOp.data,
            byDomainOp.data,
            byLogicalMovement.data,
          ].filter((entry): entry is Record<string, unknown> => Boolean(entry));
          if (existingMovements.length > 0) {
            const replay = existingMovements.every((existingMovement) =>
              sameSanitarioInventoryMovement(existingMovement, record),
            );
            results.push({
              op_id: op.client_op_id,
              client_op_id: op.client_op_id,
              domain_op_id: String(record.domain_op_id),
              status: replay ? "APPLIED" : "CONFLICT",
              reason_code: replay
                ? undefined
                : "SANITARIO_INVENTORY_IDENTITY_CONTENT_CONFLICT",
              reason_message: replay
                ? undefined
                : "Existing sanitary movement has divergent consumption content",
            });
            continue;
          }
        }

        const agendaClosureValidation = validateSanitarioAgendaClosurePush({
          ...op,
          record,
        });
        if (agendaClosureValidation) {
          results.push({
            op_id: op.client_op_id,
            status: agendaClosureValidation.status,
            reason_code: agendaClosureValidation.reason_code,
            reason_message: agendaClosureValidation.reason_message,
          });
          continue;
        }

        const taxonomyValidation = validateAnimalTaxonomyFactsOperation({
          ...op,
          record,
        });
        if (taxonomyValidation) {
          results.push({
            op_id: op.client_op_id,
            status: taxonomyValidation.status,
            reason_code: taxonomyValidation.reason_code,
            reason_message: taxonomyValidation.reason_message,
          });
          continue;
        }

        // P1.1: Reproduction Events Hardening (Payload v1 + Episode Linking)
        if (op.table === "eventos_reproducao" && op.action === "INSERT") {
          const { reproductionPayload, schemaVersion } =
            readReproductionPayload(record.payload);

          // 1. Validate Schema Version (Strict)
          if (schemaVersion !== 1) {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "PAYLOAD_SCHEMA_VERSION_REQUIRED",
              reason_message: "Reproduction events must have schema_version: 1",
            });
            continue;
          }

          // 2. Validate Macho for Cobertura/IA
          if (
            (record.tipo === "cobertura" || record.tipo === "IA") &&
            !record.macho_id
          ) {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "VALIDATION_ERROR",
              reason_message: "Macho_id is required for Cobertura/IA",
            });
            continue;
          }

          if (isSyncedReproductionDetailOperation({ ...op, record })) {
            const dependency = await resolveReproductionDiagnosisDependency({
              operation: { ...op, record },
              operations: legacyOps,
              processedResults: results,
              fazendaId: fazenda_id,
              loadRemoteEvent: async (trustedFazendaId, eventId) => {
                const { data, error } = await supabase
                  .from("eventos")
                  .select("id, fazenda_id, dominio, animal_id, occurred_at, payload")
                  .eq("id", eventId)
                  .eq("fazenda_id", trustedFazendaId)
                  .maybeSingle();
                return { data, error };
              },
            });
            if (dependency.status !== "READY") {
              results.push({
                op_id: op.client_op_id,
                status: dependency.status,
                retryable: dependency.status === "RETRYABLE",
                reason_code: dependency.reason_code,
                reason_message: dependency.reason_message,
              });
              continue;
            }

            const episodeId =
              typeof reproductionPayload.episode_evento_id === "string"
                ? reproductionPayload.episode_evento_id
                : "";
            const { data: episode, error: episodeError } = episodeId
              ? await supabase
                  .from("eventos")
                  .select(
                    "id, fazenda_id, animal_id, occurred_at, payload, eventos_reproducao(tipo)",
                  )
                  .eq("id", episodeId)
                  .eq("fazenda_id", fazenda_id)
                  .eq("animal_id", dependency.event.animal_id)
                  .maybeSingle()
              : { data: null, error: null };
            if (episodeError) {
              results.push({
                op_id: op.client_op_id,
                status: "REJECTED",
                reason_code: "INVALID_EPISODE_REFERENCE",
                reason_message: episodeError.message,
              });
              continue;
            }
            const episodeType = readLinkedReproductionType(
              episode?.eventos_reproducao,
            );
            const factualIssue =
              record.tipo === "diagnostico"
                ? validatePregnancyDiagnosis({
                    detail: record,
                    event: dependency.event,
                    episode,
                    episodeType,
                    fazendaId: fazenda_id,
                  })
                : validateOptionalReproductionEpisode({
                    detail: record,
                    event: dependency.event,
                    episode,
                    episodeType,
                    fazendaId: fazenda_id,
                  });
            if (factualIssue) {
              results.push({
                op_id: op.client_op_id,
                status: "REJECTED",
                reason_code: factualIssue,
                reason_message: "Reproduction detail failed factual validation",
              });
              continue;
            }
          }
        }

        const reproductionDetail =
          op.table === "eventos" &&
          op.action === "INSERT" &&
          typeof record.id === "string"
            ? findSyncedReproductionDetailForEvent(record.id, legacyOps)
            : null;
        if (reproductionDetail && record.corrige_evento_id != null) {
          const correctedId = String(record.corrige_evento_id);
          const [
            { data: correctedEvent, error: correctedError },
            { data: correctionChildren, error: childrenError },
          ] = await Promise.all([
            supabase
              .from("eventos")
              .select(
                "id, fazenda_id, dominio, animal_id, occurred_at, eventos_reproducao(tipo)",
              )
              .eq("id", correctedId)
              .eq("fazenda_id", fazenda_id)
              .maybeSingle(),
            supabase
              .from("eventos")
              .select("id")
              .eq("fazenda_id", fazenda_id)
              .eq("corrige_evento_id", correctedId)
              .is("deleted_at", null),
          ]);
          if (correctedError || childrenError) {
            results.push({
              op_id: op.client_op_id,
              status: "RETRYABLE",
              retryable: true,
              reason_code: "REPRODUCTION_CORRECTION_LOOKUP_FAILED",
              reason_message: correctedError?.message ?? childrenError?.message,
            });
            continue;
          }
          if (!correctedEvent) {
            results.push({
              op_id: op.client_op_id,
              status: "BLOCKED_DEPENDENCY",
              retryable: false,
              reason_code: "REPRODUCTION_CORRECTED_EVENT_NOT_APPLIED",
              reason_message:
                "Correction is blocked until the corrected event is available",
            });
            continue;
          }
          const correctionIssue = validateReproductionCorrection({
            event: { ...record, fazenda_id },
            detail: reproductionDetail.record,
            correctedEvent,
            correctedType: readLinkedReproductionType(
              correctedEvent.eventos_reproducao,
            ),
            directChildren: correctionChildren ?? [],
            fazendaId: fazenda_id,
          });
          if (correctionIssue) {
            results.push({
              op_id: op.client_op_id,
              status:
                correctionIssue === "REPRODUCTION_CORRECTION_BRANCH_CONFLICT"
                  ? "CONFLICT"
                  : "REJECTED",
              reason_code: correctionIssue,
              reason_message:
                "Reproductive correction failed append-only validation",
            });
            continue;
          }
          const rewritesBirthChildren =
            reproductionDetail.record.tipo === "parto" &&
            legacyOps.some(
              (candidate) =>
                (isBirthCalfOperation(candidate) &&
                  readBirthEventId(candidate.record) === record.id) ||
                (isBirthAgendaOperation(candidate) &&
                  readAgendaBirthEventId(candidate.record) === record.id),
            );
          if (rewritesBirthChildren) {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "REPRODUCTION_CORRECTION_BIRTH_CHILDREN_UNSUPPORTED",
              reason_message:
                "Birth correction cannot recreate calves or neonatal agenda",
            });
            continue;
          }
        }

        const isBirthCalf = isBirthCalfOperation({ ...op, record });
        const isBirthAgenda = isBirthAgendaOperation({ ...op, record });
        if (isBirthCalf || isBirthAgenda) {
          const birthEventId = isBirthCalf
            ? readBirthEventId(record)
            : readAgendaBirthEventId(record);
          const birthEventOp = legacyOps.find(
            (candidate) =>
              candidate.table === "eventos" &&
              candidate.action === "INSERT" &&
              candidate.record?.id === birthEventId,
          );
          const birthDetailOp = birthEventId
            ? findSyncedReproductionDetailForEvent(birthEventId, legacyOps)
            : null;
          let parentEvent: Record<string, unknown> | null = null;
          let parentType: string | null = null;
          if (birthEventOp || birthDetailOp) {
            if (
              !birthEventOp ||
              !birthDetailOp ||
              birthDetailOp.record.tipo !== "parto" ||
              !isAppliedResult(results, birthEventOp.client_op_id) ||
              !isAppliedResult(results, birthDetailOp.client_op_id)
            ) {
              results.push({
                op_id: op.client_op_id,
                status: "BLOCKED_DEPENDENCY",
                retryable: false,
                reason_code: "REPRODUCTION_BIRTH_FACT_NOT_APPLIED",
                reason_message:
                  "Birth dependent is blocked until event and detail are applied",
              });
              continue;
            }
            parentEvent = { ...birthEventOp.record, fazenda_id };
            parentType = String(birthDetailOp.record.tipo);
          } else if (birthEventId) {
            const { data: remoteBirth, error: remoteBirthError } =
              await supabase
                .from("eventos")
                .select(
                  "id, fazenda_id, dominio, animal_id, eventos_reproducao(tipo)",
                )
                .eq("id", birthEventId)
                .eq("fazenda_id", fazenda_id)
                .maybeSingle();
            if (remoteBirthError) {
              results.push({
                op_id: op.client_op_id,
                status: "RETRYABLE",
                retryable: true,
                reason_code: "REPRODUCTION_BIRTH_LOOKUP_FAILED",
                reason_message: remoteBirthError.message,
              });
              continue;
            }
            parentEvent = remoteBirth;
            parentType = readLinkedReproductionType(
              remoteBirth?.eventos_reproducao,
            );
          }
          if (
            !parentEvent ||
            parentEvent.fazenda_id !== fazenda_id ||
            parentEvent.dominio !== "reproducao" ||
            parentType !== "parto"
          ) {
            results.push({
              op_id: op.client_op_id,
              status: "BLOCKED_DEPENDENCY",
              retryable: false,
              reason_code: "REPRODUCTION_BIRTH_FACT_NOT_APPLIED",
              reason_message: "Birth fact is missing or incompatible",
            });
            continue;
          }
          if (isBirthCalf && record.mae_id !== parentEvent.animal_id) {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "REPRODUCTION_CALF_MOTHER_MISMATCH",
              reason_message: "Calf mother must match the birth event animal",
            });
            continue;
          }
          if (isBirthAgenda) {
            const calfId = record.animal_id;
            const calfOp = legacyOps.find(
              (candidate) =>
                isBirthCalfOperation(candidate) &&
                candidate.record.id === calfId &&
                readBirthEventId(candidate.record) === birthEventId,
            );
            if (calfOp && !isAppliedResult(results, calfOp.client_op_id)) {
              results.push({
                op_id: op.client_op_id,
                status: "BLOCKED_DEPENDENCY",
                retryable: false,
                reason_code: "REPRODUCTION_CALF_NOT_APPLIED",
                reason_message:
                  "Neonatal agenda is blocked until the calf is applied",
              });
              continue;
            }
            if (!calfOp && typeof calfId === "string") {
              const { data: remoteCalf, error: remoteCalfError } =
                await supabase
                  .from("animais")
                  .select("id, fazenda_id, payload")
                  .eq("id", calfId)
                  .eq("fazenda_id", fazenda_id)
                  .maybeSingle();
              if (remoteCalfError) {
                results.push({
                  op_id: op.client_op_id,
                  status: "RETRYABLE",
                  retryable: true,
                  reason_code: "REPRODUCTION_CALF_LOOKUP_FAILED",
                  reason_message: remoteCalfError.message,
                });
                continue;
              }
              if (
                !remoteCalf ||
                readBirthEventId(remoteCalf) !== birthEventId
              ) {
                results.push({
                  op_id: op.client_op_id,
                  status: "BLOCKED_DEPENDENCY",
                  retryable: false,
                  reason_code: "REPRODUCTION_CALF_NOT_APPLIED",
                  reason_message:
                    "Neonatal agenda requires a calf from the same birth event",
                });
                continue;
              }
            }
          }
        }

        const reproductionReplayTable = reproductionDetail
          ? "eventos"
          : isSyncedReproductionDetailOperation({ ...op, record })
            ? "eventos_reproducao"
            : isBirthCalf
              ? "animais"
              : isBirthAgenda
                ? "agenda_itens"
                : null;
        if (reproductionReplayTable) {
          const keyField =
            reproductionReplayTable === "eventos_reproducao"
              ? "evento_id"
              : "id";
          const keyValue = record[keyField];
          const { data: existing, error: existingError } = await supabase
            .from(reproductionReplayTable)
            .select("*")
            .eq(keyField, keyValue)
            .eq("fazenda_id", fazenda_id)
            .maybeSingle();
          if (existingError) {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "REPRODUCTION_REPLAY_LOOKUP_FAILED",
              reason_message: existingError.message,
            });
            continue;
          }
          if (existing) {
            const incoming = {
              ...record,
              fazenda_id,
              client_id,
              client_op_id: op.client_op_id,
              client_tx_id,
            };
            if (
              sameReproductionDiagnosisRecord(
                reproductionReplayTable,
                existing,
                incoming,
              )
            ) {
              results.push({ op_id: op.client_op_id, status: "APPLIED" });
            } else {
              results.push({
                op_id: op.client_op_id,
                status: "CONFLICT",
                reason_code: "REPRODUCTION_IDENTITY_CONFLICT",
                reason_message:
                  "Reproduction identity already exists with divergent content",
              });
            }
            continue;
          }
        }

        if (op.table === "eventos" && op.action === "INSERT") {
          const agendaSourceTaskId = inferAgendaSourceTaskIdForEventInsert(
            { ...op, record },
            legacyOps,
          );

          if (agendaSourceTaskId) {
            // Older gestures may carry the source only in the companion agenda
            // update. Persist that established relationship so the database can
            // serialize admission against withdrawal cancellation as well.
            if (!record.source_task_id) record.source_task_id = agendaSourceTaskId;
            const { data: agendaItem, error: agendaError } = await supabase
              .from("agenda_itens")
              .select("id, status, source_evento_id")
              .eq("id", agendaSourceTaskId)
              .eq("fazenda_id", fazenda_id)
              .is("deleted_at", null)
              .maybeSingle();

            if (agendaError) {
              results.push({
                op_id: op.client_op_id,
                status: "REJECTED",
                reason_code: "AGENDA_SOURCE_LOOKUP_FAILED",
                reason_message: agendaError.message,
              });
              continue;
            }

            if (
              agendaItem?.status === "concluido" &&
              typeof agendaItem.source_evento_id === "string" &&
              agendaItem.source_evento_id.length > 0
            ) {
              results.push({
                op_id: op.client_op_id,
                status: "REJECTED",
                reason_code: "agenda_already_completed_by_event",
                reason_message: `Agenda item already completed by event ${agendaItem.source_evento_id}`,
              });
              continue;
            }
          }
        }

        // P0: Execute with user client (RLS enforced)
        let query;
        if (op.action === "INSERT") {
          query = supabase
            .from(op.table)
            .insert({
              ...record,
              fazenda_id,
              client_id,
              client_op_id: op.client_op_id,
              client_tx_id,
            })
            .select(); // Request representation to avoid PGRST204
        } else if (op.action === "UPDATE") {
          const match = buildMutationMatch(op, fazenda_id);
          if (!match) {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "VALIDATION_MISSING_PRIMARY_KEY",
              reason_message: `Operation UPDATE on ${op.table} missing id/evento_id/user_id`,
            });
            continue;
          }
          query = supabase.from(op.table).update(record).match(match).select(); // Request representation to avoid PGRST204
        } else if (op.action === "DELETE") {
          const match = buildMutationMatch(op, fazenda_id);
          if (!match) {
            results.push({
              op_id: op.client_op_id,
              status: "REJECTED",
              reason_code: "VALIDATION_MISSING_PRIMARY_KEY",
              reason_message: `Operation DELETE on ${op.table} missing id/evento_id/user_id`,
            });
            continue;
          }
          query = supabase
            .from(op.table)
            .update({
              deleted_at: new Date().toISOString(),
              client_id,
              client_op_id: op.client_op_id,
              client_tx_id,
            })
            .match(match)
            .select(); // Request representation to avoid PGRST204
        }

        const { data, error } = await query!;

        if (error) {
          const legacyRecovery = op.table === "sociedade_animais" && !!op.record.payload &&
            typeof op.record.payload === "object" && !Array.isArray(op.record.payload) &&
            "legacyExpectedBefore" in op.record.payload;
          if (op.table === "sociedade_animais" && error.message?.includes("WITHDRAWAL_LEGACY_STALE")) {
            results.push({ op_id: op.client_op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_LEGACY_REVIEW_REQUIRED" });
            continue;
          }
          if (legacyRecovery && error.code === "42501") {
            results.push({ op_id: op.client_op_id, status: "RETRYABLE", reason_code: "WITHDRAWAL_PERMISSION_RETRY" });
            continue;
          }
          const normalized = normalizeDbError(error, op);
          if (normalized.status === "APPLIED_ALTERED") {
            results.push({
              op_id: op.client_op_id,
              status: "APPLIED_ALTERED",
              altered: normalized.altered,
            });
          } else if (normalized.status === "APPLIED") {
            results.push({ op_id: op.client_op_id, status: "APPLIED" });
          } else {
            results.push({
              op_id: op.client_op_id,
              status: normalized.reason_code === "REPRODUCTION_PROJECTION_STALE" ? "CONFLICT" : "REJECTED",
              reason_code: normalized.reason_code,
              reason_message: normalized.reason_message,
            });
          }
        } else if (isUnappliedLotUpdate(op, data)) {
          results.push({
            op_id: op.client_op_id,
            status: "REJECTED",
            reason_code: "LOT_UPDATE_NOT_APPLIED",
            reason_message: "Atualização do lote não afetou nenhuma linha.",
          });
        } else if (
          stateRevisionPolicy.protected &&
          Array.isArray(data) &&
          data.length === 0
        ) {
          let currentRevision: number | undefined;
          if (primaryKey) {
            let currentQuery = supabase
              .from(op.table)
              .select("revision")
              .eq(primaryKey.field, primaryKey.value);
            if (TABLES_WITH_FAZENDA.has(op.table)) {
              currentQuery = currentQuery.eq("fazenda_id", fazenda_id);
            }
            const { data: current } = await currentQuery.maybeSingle();
            if (typeof current?.revision === "number") {
              currentRevision = current.revision;
            }
          }
          results.push({
            op_id: op.client_op_id,
            status: "CONFLICT",
            retryable: false,
            reason_code: "STATE_REVISION_CONFLICT",
            reason_message: "State changed concurrently during the mutation",
            ...(currentRevision === undefined
              ? {}
              : { current_revision: currentRevision }),
          });
        } else {
          if (
            op.table === "protocolos_sanitarios" ||
            op.table === "protocolos_sanitarios_itens" ||
            op.table === "fazenda_sanidade_config"
          ) {
            recomputeTablesTouched.add(op.table);
          }
          results.push({ op_id: op.client_op_id, status: "APPLIED" });
        }
      } catch (e: unknown) {
        results.push(buildInternalErrorResult(rawOp, e));
      }
    }

    if (recomputeTablesTouched.size > 0) {
      const { error: recomputeError } = await supabase.rpc(
        "sanitario_recompute_agenda_for_fazenda",
        {
          _fazenda_id: fazenda_id,
          _as_of: new Date().toISOString().slice(0, 10),
        },
      );

      if (recomputeError) {
        console.warn(
          `[sync-batch] Failed to recompute sanitary agenda for farm ${fazenda_id}: ${recomputeError.message}`,
        );
      }
    }

    return new Response(
      JSON.stringify({
        server_tx_id: `srv-${client_tx_id.slice(0, 8)}`,
        client_tx_id,
        results,
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      },
    );
  } catch (e: unknown) {
    const error = e instanceof Error ? e : new Error(String(e));
    console.error("[sync-batch] Fatal error:", error.message);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 500,
    });
  }
});
