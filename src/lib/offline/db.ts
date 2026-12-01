import type { SanitaryParticipationV3, SanitaryDeclarationV3, SanitaryResultV3, SanitaryContinuationV3, SanitaryParticipationDraftV3 } from "@/lib/sanitario/execution/sanitaryCollaborationTypesV3";
import Dexie, { type Table } from "dexie";
import type { TelemetryFlushCursor } from "./types";
import {
  type AgendaItem,
  type AnimaisSociedade,
  type Animal,
  type CatalogoDoencaNotificavel,
  type CatalogoProtocoloOficial,
  type CatalogoProtocoloOficialItem,
  type CategoriaZootecnica,
  type Contraparte,
  type Evento,
  type EventoAnimalLocalV2,
  type EventoComercial,
  type EventoEcc,
  type EventoFinanceiro,
  type EventoMovimentacao,
  type EventoNutricao,
  type EventoPastoAvaliacao,
  type EventoPesagem,
  type EventoReproducao,
  type EventoSanitario,
  type FazendaSanidadeConfig,
  type FinanceCategory,
  type FinanceTransaction,
  type Gesture,
  type Insumo,
  type InsumoApresentacao,
  type InsumoLote,
  type InsumoMovimentacao,
  type Lote,
  type Operation,
  type Pasto,
  type PastoOcupacao,
  type PilotMetricEvent,
  type ProdutoVeterinarioCatalogEntry,
  type ProtocoloSanitario,
  type ProtocoloSanitarioItem,
  type PullCursor,
  type Rejection,
  type SanitarioAgendaAnimalLocalV2,
  type SanitarioAgendaClosureLocalV2,
  type SanitarioAgendaLocalV2,
  type SanitarioCaso,
  type SanitarioFonteCoberturaCampoLocalV2,
  type SanitarioFonteTecnicaLocalV2,
  type SanitarioProductClassDefaultRuleLocalV2,
  type SanitarioProductClassGroupLocalV2,
  type SanitarioProductClassGroupMemberLocalV2,
  type SanitarioProductClassLocalV2,
  type SanitarioProdutoClassLinkLocalV2,
  type SanitarioProdutoCarenciaRuleLocalV2,
  type SanitarioProdutoCarenciaFonteLocalV2,
  type SanitarioProdutoDoseRuleLocalV2,
  type SanitarioProdutoEspecieAutorizacaoLocalV2,
  type SanitarioProdutoFonteLocalV2,
  type SanitarioProdutoLocalV2,
  type SanitarioProtocoloItemVersionLocalV2,
  type SanitarioProtocoloLocalV2,
  type SanitarioV2CutoverManifest,
  type SociedadeAnimal,
  type SociedadePecuaria,
} from "./types";
import type { ReconciliationObligation } from "./reconciliationTypes";

export const LOCAL_OWNERSHIP_KEY = "local-session";

export interface AnimalEditDraftVersion {
  user_id: string;
  fazenda_id: string;
  animal_id: string;
  version_id: string;
  baseline: Animal;
  values: Record<string, unknown>;
  submission?: { version_id: string; client_tx_id: string; client_op_id: string };
}

export interface AnimalEditDraft extends AnimalEditDraftVersion {
  conflicts?: AnimalEditDraftVersion[];
}

export interface LocalOwnership {
  key: string;
  owner_user_id: string | null;
  updated_at: string;
  verified_farms?: Record<string, {
    role: "owner" | "manager" | "cowboy" | null;
    verified_at: string;
    metadata?: Record<string, unknown> | null;
  }>;
  offline_revalidation_required?: boolean;
  farm_access_revision?: number;
}

function belongsToLegacyMovementBundle(op: Operation, event: Operation) {
  if (op.client_tx_id !== event.client_tx_id) return false;
  if (op.client_op_id === event.client_op_id) return true;
  if (op.table === "eventos_movimentacao")
    return op.record?.evento_id === event.record.id;
  return isLegacyAnimalLocationUpdate(op, event);
}

function isLegacyAnimalLocationUpdate(op: Operation, event: Operation) {
  return (
    op.table === "animais" &&
    op.action === "UPDATE" &&
    op.record?.id === event.record.animal_id &&
    Object.prototype.hasOwnProperty.call(op.record, "lote_id")
  );
}

export interface LocalImportLine {
  fazenda_id: string;
  import_id: string;
  entity: "animais" | "lotes" | "pastos";
  line_number: number;
  identity: string;
  local_status: "not_submitted" | "queued" | "preview_error" | "retryable" | "conflict";
  message?: string;
  created_at: string;
}

export class OfflineDB extends Dexie {
  local_ownership!: Table<LocalOwnership, string>;
  local_import_lines!: Table<LocalImportLine, [string, string, number]>;
  local_animal_edit_drafts_v2!: Table<AnimalEditDraft, [string, string, string]>;

  // State Stores (Cópia local para leitura)
  state_animais!: Table<Animal, string>;
  state_lotes!: Table<Lote, string>;
  state_pastos!: Table<Pasto, string>;
  state_pasto_ocupacoes!: Table<PastoOcupacao, string>;
  state_agenda_itens!: Table<AgendaItem, string>;
  state_contrapartes!: Table<Contraparte, string>;
  state_animais_sociedade!: Table<AnimaisSociedade, string>; // LEGACY FASE 2.2
  state_sociedades_pecuarias!: Table<SociedadePecuaria, string>; // PATCH FASE 9
  state_sociedade_animais!: Table<SociedadeAnimal, string>; // PATCH FASE 9
  state_categorias_zootecnicas!: Table<CategoriaZootecnica, string>; // FASE 2.3
  state_protocolos_sanitarios!: Table<ProtocoloSanitario, string>;
  state_protocolos_sanitarios_itens!: Table<ProtocoloSanitarioItem, string>;
  state_fazenda_sanidade_config!: Table<FazendaSanidadeConfig, string>;
  state_sanitario_casos!: Table<SanitarioCaso, string>;
  state_insumos!: Table<Insumo, string>;
  state_insumo_apresentacoes!: Table<InsumoApresentacao, string>;
  state_insumo_lotes!: Table<InsumoLote, string>;
  state_insumo_movimentacoes!: Table<InsumoMovimentacao, string>;
  state_finance_categories!: Table<FinanceCategory, string>;
  state_finance_transactions!: Table<FinanceTransaction, string>;

  // Event Stores (Log local)
  event_eventos!: Table<Evento, string>;
  event_eventos_sanitario!: Table<EventoSanitario, string>;
  event_eventos_pesagem!: Table<EventoPesagem, string>;
  event_eventos_nutricao!: Table<EventoNutricao, string>;
  event_eventos_movimentacao!: Table<EventoMovimentacao, string>;
  event_eventos_pasto_avaliacao!: Table<EventoPastoAvaliacao, string>;
  event_eventos_reproducao!: Table<EventoReproducao, string>;
  event_eventos_financeiro!: Table<EventoFinanceiro, string>;
  event_eventos_ecc!: Table<EventoEcc, string>;
  event_eventos_comercial!: Table<EventoComercial, string>;
  event_eventos_animais!: Table<EventoAnimalLocalV2, string>;

  // Queue Stores
  queue_gestures!: Table<Gesture, string>;
  queue_ops!: Table<Operation, string>;
  queue_rejections!: Table<Rejection, number>;
  sync_pull_cursors!: Table<PullCursor, string>;
  sync_reconcile_obligations!: Table<ReconciliationObligation, string>;
  sync_sanitario_v2_cutovers!: Table<SanitarioV2CutoverManifest, string>;
  metrics_events!: Table<PilotMetricEvent, string>;
  telemetry_flush_cursors!: Table<TelemetryFlushCursor, string>;
  catalog_produtos_veterinarios!: Table<ProdutoVeterinarioCatalogEntry, string>;
  catalog_protocolos_oficiais!: Table<CatalogoProtocoloOficial, string>;
  catalog_protocolos_oficiais_itens!: Table<
    CatalogoProtocoloOficialItem,
    string
  >;
  catalog_doencas_notificaveis!: Table<CatalogoDoencaNotificavel, string>;
  catalog_sanitario_product_classes_v2!: Table<
    SanitarioProductClassLocalV2,
    string
  >;
  catalog_sanitario_product_class_groups_v2!: Table<
    SanitarioProductClassGroupLocalV2,
    string
  >;
  catalog_sanitario_product_class_group_members_v2!: Table<
    SanitarioProductClassGroupMemberLocalV2,
    string
  >;
  catalog_sanitario_produto_class_links_v2!: Table<
    SanitarioProdutoClassLinkLocalV2,
    string
  >;
  catalog_sanitario_product_class_default_rules_v2!: Table<
    SanitarioProductClassDefaultRuleLocalV2,
    string
  >;
  catalog_sanitario_fontes_tecnicas_v2!: Table<
    SanitarioFonteTecnicaLocalV2,
    string
  >;
  catalog_sanitario_fonte_cobertura_campos_v2!: Table<
    SanitarioFonteCoberturaCampoLocalV2,
    string
  >;
  catalog_sanitario_produtos_v2!: Table<SanitarioProdutoLocalV2, string>;
  catalog_sanitario_produto_especie_autorizacao_v2!: Table<
    SanitarioProdutoEspecieAutorizacaoLocalV2,
    string
  >;
  catalog_sanitario_produto_fontes_v2!: Table<
    SanitarioProdutoFonteLocalV2,
    [string, string, string]
  >;
  catalog_sanitario_produto_dose_rules_v2!: Table<
    SanitarioProdutoDoseRuleLocalV2,
    string
  >;
  catalog_sanitario_produto_carencia_rules_v2!: Table<
    SanitarioProdutoCarenciaRuleLocalV2,
    string
  >;
  catalog_sanitario_produto_carencia_fontes_v2!: Table<
    SanitarioProdutoCarenciaFonteLocalV2,
    [string, string, string]
  >;
  catalog_sanitario_protocolos_v2!: Table<SanitarioProtocoloLocalV2, string>;
  catalog_sanitario_protocolo_itens_versions_v2!: Table<
    SanitarioProtocoloItemVersionLocalV2,
    string
  >;
  ops_sanitario_participacoes!: Table<SanitaryParticipationV3, string>;
  ops_sanitario_participacao_operacoes!: Table<SanitaryDeclarationV3, string>;
  ops_sanitario_agenda_resultados!: Table<SanitaryResultV3, string>;
  ops_sanitario_continuidade_solicitacoes!: Table<SanitaryContinuationV3, string>;
  local_sanitario_participacoes!: Table<SanitaryParticipationDraftV3, string>;
  ops_sanitario_agenda_v2!: Table<SanitarioAgendaLocalV2, string>;
  ops_sanitario_agenda_animais_v2!: Table<
    SanitarioAgendaAnimalLocalV2,
    [string, string]
  >;
  ops_sanitario_agenda_closures_v2!: Table<
    SanitarioAgendaClosureLocalV2,
    string
  >;

  constructor(name = "RebanhoSync") {
    super(name);

    // Versão 1 - Schema inicial
    this.version(1).stores({
      // State: id é a PK. Índices para buscas comuns.
      state_animais:
        "id, [fazenda_id+identificacao], [fazenda_id+lote_id], fazenda_id",
      state_lotes: "id, fazenda_id",
      state_pastos: "id, fazenda_id",
      state_agenda_itens: "id, fazenda_id, [fazenda_id+data_prevista]",
      state_contrapartes: "id, fazenda_id",
      state_protocolos_sanitarios: "id, fazenda_id",
      state_protocolos_sanitarios_itens: "id, fazenda_id, protocolo_id",

      // Events: PK é id (ou evento_id)
      event_eventos: "id, [fazenda_id+animal_id+occurred_at], fazenda_id",
      event_eventos_sanitario: "evento_id, fazenda_id",
      event_eventos_pesagem: "evento_id, fazenda_id",
      event_eventos_nutricao: "evento_id, fazenda_id",
      event_eventos_movimentacao: "evento_id, fazenda_id",
      event_eventos_reproducao: "evento_id, fazenda_id",
      event_eventos_financeiro: "evento_id, fazenda_id",

      // Queue
      queue_gestures: "client_tx_id, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections: "++id, client_tx_id, fazenda_id",
    });

    // Versão 2 - Adicionar índice animal_id para queries diretas
    this.version(2).stores({
      // Event: Adicionar animal_id como índice simples em event_eventos
      event_eventos:
        "id, [fazenda_id+animal_id+occurred_at], fazenda_id, animal_id",
      // Agenda: Adicionar animal_id em state_agenda_itens
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], animal_id",
      // Manter índices existentes das tabelas state
      state_animais:
        "id, [fazenda_id+identificacao], [fazenda_id+lote_id], fazenda_id",
      state_lotes: "id, fazenda_id",
      state_pastos: "id, fazenda_id",
      state_contrapartes: "id, fazenda_id",
      state_protocolos_sanitarios: "id, fazenda_id",
      state_protocolos_sanitarios_itens: "id, fazenda_id, protocolo_id",
      // Manter índices existentes das tabelas event
      event_eventos_sanitario: "evento_id, fazenda_id",
      event_eventos_pesagem: "evento_id, fazenda_id",
      event_eventos_nutricao: "evento_id, fazenda_id",
      event_eventos_movimentacao: "evento_id, fazenda_id",
      event_eventos_reproducao: "evento_id, fazenda_id",
      event_eventos_financeiro: "evento_id, fazenda_id",
      // Manter índices existentes da queue
      queue_gestures: "client_tx_id, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections: "++id, client_tx_id, fazenda_id",
    });

    // Versão 3 - Adicionar índices lote_id e pasto_id para navegação
    this.version(3).stores({
      // Adicionar lote_id em state_animais para query de animais por lote
      state_animais:
        "id, [fazenda_id+identificacao], [fazenda_id+lote_id], fazenda_id, lote_id",
      // Adicionar pasto_id em state_lotes para query de lotes por pasto
      state_lotes: "id, fazenda_id, pasto_id",
      // Manter índices existentes das demais tabelas
      state_pastos: "id, fazenda_id",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], animal_id",
      state_contrapartes: "id, fazenda_id",
      state_protocolos_sanitarios: "id, fazenda_id",
      state_protocolos_sanitarios_itens: "id, fazenda_id, protocolo_id",
      event_eventos:
        "id, [fazenda_id+animal_id+occurred_at], fazenda_id, animal_id",
      event_eventos_sanitario: "evento_id, fazenda_id",
      event_eventos_pesagem: "evento_id, fazenda_id",
      event_eventos_nutricao: "evento_id, fazenda_id",
      event_eventos_movimentacao: "evento_id, fazenda_id",
      event_eventos_reproducao: "evento_id, fazenda_id",
      event_eventos_financeiro: "evento_id, fazenda_id",
      queue_gestures: "client_tx_id, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections: "++id, client_tx_id, fazenda_id",
    });

    // Version 6: Clean schema with all features (requires IndexedDB reset)
    // Includes: sociedade, categorias_zootecnicas, and working queue tables
    this.version(6).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections: "++id, client_tx_id, fazenda_id",
    });

    // Version 7: Add created_at + compound [fazenda_id+created_at] index on queue_rejections
    // Enables efficient TTL purge (created_at < cutoff) and per-farm date-ordered queries
    this.version(7).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
    }).upgrade((tx) => {
      // Backfill: old records without created_at get epoch (will be treated as "oldest" → auto-purged)
      return tx.table("queue_rejections").toCollection().modify((rej) => {
        if (!rej.created_at) {
          rej.created_at = new Date(0).toISOString(); // 1970-01-01T00:00:00.000Z
        }
      });
    });

    // Version 8: local pilot metrics for usage/failure instrumentation
    this.version(8).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
      metrics_events:
        "id, fazenda_id, event_name, route, entity, created_at, [fazenda_id+created_at]",
    });

    // Version 9: Add status to metrics_events index for queryability
    this.version(9).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
      metrics_events:
        "id, fazenda_id, event_name, status, route, entity, created_at, [fazenda_id+created_at]",
    });

    // Version 10: cache local do catalogo global de produtos veterinarios
    this.version(10).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
      metrics_events:
        "id, fazenda_id, event_name, status, route, entity, created_at, [fazenda_id+created_at]",
      catalog_produtos_veterinarios:
        "id, nome, categoria, updated_at, [categoria+nome]",
    });

    // Version 11: catalogo regulatorio oficial + configuracao sanitaria da fazenda
    this.version(11).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",
      state_fazenda_sanidade_config:
        "fazenda_id, modo_calendario, uf, aptidao, sistema, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
      metrics_events:
        "id, fazenda_id, event_name, status, route, entity, created_at, [fazenda_id+created_at]",
      catalog_produtos_veterinarios:
        "id, nome, categoria, updated_at, [categoria+nome]",
      catalog_protocolos_oficiais:
        "id, slug, escopo, uf, status_legal, versao, [escopo+uf], [status_legal+aptidao]",
      catalog_protocolos_oficiais_itens:
        "id, template_id, area, gatilho_tipo, requires_vet, requires_gta, gera_agenda",
      catalog_doencas_notificaveis:
        "codigo, nome, especie_alvo, tipo_notificacao, updated_at",
    });

    // Version 12: pasto_ocupacoes — estado materializado de ocupacao de pasto por lote.
    // Read model derivado de eventos de movimentacao lote->pasto.
    this.version(12).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_pasto_ocupacoes:
        "id, fazenda_id, pasto_id, lote_id, status, [fazenda_id+pasto_id], [fazenda_id+lote_id], deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",
      state_fazenda_sanidade_config:
        "fazenda_id, modo_calendario, uf, aptidao, sistema, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
      metrics_events:
        "id, fazenda_id, event_name, status, route, entity, created_at, [fazenda_id+created_at]",
      catalog_produtos_veterinarios:
        "id, nome, categoria, updated_at, [categoria+nome]",
      catalog_protocolos_oficiais:
        "id, slug, escopo, uf, status_legal, versao, [escopo+uf], [status_legal+aptidao]",
      catalog_protocolos_oficiais_itens:
        "id, template_id, area, gatilho_tipo, requires_vet, requires_gta, gera_agenda",
      catalog_doencas_notificaveis:
        "codigo, nome, especie_alvo, tipo_notificacao, updated_at",
    });

    // Version 13: eventos_pasto_avaliacao — registro historico de ronda/avaliacao de pasto.
    this.version(13).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_pasto_ocupacoes:
        "id, fazenda_id, pasto_id, lote_id, status, [fazenda_id+pasto_id], [fazenda_id+lote_id], deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",
      state_fazenda_sanidade_config:
        "fazenda_id, modo_calendario, uf, aptidao, sistema, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_pasto_avaliacao:
        "evento_id, fazenda_id, pasto_id, lote_id, ocupacao_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
      metrics_events:
        "id, fazenda_id, event_name, status, route, entity, created_at, [fazenda_id+created_at]",
      catalog_produtos_veterinarios:
        "id, nome, categoria, updated_at, [categoria+nome]",
      catalog_protocolos_oficiais:
        "id, slug, escopo, uf, status_legal, versao, [escopo+uf], [status_legal+aptidao]",
      catalog_protocolos_oficiais_itens:
        "id, template_id, area, gatilho_tipo, requires_vet, requires_gta, gera_agenda",
      catalog_doencas_notificaveis:
        "codigo, nome, especie_alvo, tipo_notificacao, updated_at",
    });

    // Version 14: casos sanitarios por animal para acompanhamento longitudinal.
    this.version(14).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_pasto_ocupacoes:
        "id, fazenda_id, pasto_id, lote_id, status, [fazenda_id+pasto_id], [fazenda_id+lote_id], deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",
      state_fazenda_sanidade_config:
        "fazenda_id, modo_calendario, uf, aptidao, sistema, deleted_at",
      state_sanitario_casos:
        "id, fazenda_id, animal_id, status, tipo, [fazenda_id+animal_id], [fazenda_id+status], source_alert_evento_id, deleted_at",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, sanitario_caso_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_pasto_avaliacao:
        "evento_id, fazenda_id, pasto_id, lote_id, ocupacao_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
      metrics_events:
        "id, fazenda_id, event_name, status, route, entity, created_at, [fazenda_id+created_at]",
      catalog_produtos_veterinarios:
        "id, nome, categoria, updated_at, [categoria+nome]",
      catalog_protocolos_oficiais:
        "id, slug, escopo, uf, status_legal, versao, [escopo+uf], [status_legal+aptidao]",
      catalog_protocolos_oficiais_itens:
        "id, template_id, area, gatilho_tipo, requires_vet, requires_gta, gera_agenda",
      catalog_doencas_notificaveis:
        "codigo, nome, especie_alvo, tipo_notificacao, updated_at",
    });

    // Version 15: inventario tenant-scoped de insumos, apresentacoes, lotes e movimentacoes.
    this.version(15).stores({
      state_animais:
        "id, fazenda_id, [fazenda_id+lote_id], [fazenda_id+status], lote_id, deleted_at",
      state_lotes: "id, fazenda_id, pasto_id, deleted_at",
      state_pastos: "id, fazenda_id, deleted_at",
      state_pasto_ocupacoes:
        "id, fazenda_id, pasto_id, lote_id, status, [fazenda_id+pasto_id], [fazenda_id+lote_id], deleted_at",
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, deleted_at",
      state_contrapartes: "id, fazenda_id, deleted_at",
      state_animais_sociedade:
        "id, [fazenda_id+animal_id], fazenda_id, animal_id, contraparte_id, deleted_at, fim",
      state_categorias_zootecnicas: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios: "id, fazenda_id, deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, deleted_at",
      state_fazenda_sanidade_config:
        "fazenda_id, modo_calendario, uf, aptidao, sistema, deleted_at",
      state_sanitario_casos:
        "id, fazenda_id, animal_id, status, tipo, [fazenda_id+animal_id], [fazenda_id+status], source_alert_evento_id, deleted_at",
      state_insumos:
        "id, fazenda_id, tipo, produto_veterinario_id, ativo, deleted_at, [fazenda_id+tipo]",
      state_insumo_apresentacoes:
        "id, fazenda_id, insumo_id, unidade_compra, deleted_at, [fazenda_id+insumo_id]",
      state_insumo_lotes:
        "id, fazenda_id, insumo_id, apresentacao_id, status, validade, deleted_at, [fazenda_id+insumo_id], [fazenda_id+status]",
      state_insumo_movimentacoes:
        "id, fazenda_id, insumo_id, insumo_lote_id, tipo, occurred_at, source_evento_id, deleted_at, [fazenda_id+insumo_lote_id], [fazenda_id+source_evento_id]",

      event_eventos:
        "id, fazenda_id, [fazenda_id+dominio], [fazenda_id+occurred_at], animal_id, lote_id, sanitario_caso_id, deleted_at",
      event_eventos_sanitario: "evento_id, fazenda_id, deleted_at",
      event_eventos_pesagem: "evento_id, fazenda_id, deleted_at",
      event_eventos_nutricao: "evento_id, fazenda_id, deleted_at",
      event_eventos_movimentacao: "evento_id, fazenda_id, deleted_at",
      event_eventos_pasto_avaliacao:
        "evento_id, fazenda_id, pasto_id, lote_id, ocupacao_id, deleted_at",
      event_eventos_reproducao: "evento_id, fazenda_id, deleted_at",
      event_eventos_financeiro: "evento_id, fazenda_id, deleted_at",

      queue_gestures: "client_tx_id, status, [status+created_at], fazenda_id",
      queue_ops: "client_op_id, client_tx_id, fazenda_id",
      queue_rejections:
        "++id, client_tx_id, fazenda_id, created_at, [fazenda_id+created_at]",
      metrics_events:
        "id, fazenda_id, event_name, status, route, entity, created_at, [fazenda_id+created_at]",
      catalog_produtos_veterinarios:
        "id, nome, categoria, updated_at, [categoria+nome]",
      catalog_protocolos_oficiais:
        "id, slug, escopo, uf, status_legal, versao, [escopo+uf], [status_legal+aptidao]",
      catalog_protocolos_oficiais_itens:
        "id, template_id, area, gatilho_tipo, requires_vet, requires_gta, gera_agenda",
      catalog_doencas_notificaveis:
        "codigo, nome, especie_alvo, tipo_notificacao, updated_at",
    });

    // Version 16: ECC individual event detail store
    this.version(16).stores({
      event_eventos_ecc: "event_id, fazenda_id, animal_id, deleted_at",
    });

    // Version 17: ledger gerencial administrativo / lançamento financeiro gerencial
    this.version(17).stores({
      state_finance_categories:
        "id, fazenda_id, tipo, ativo, deleted_at, [fazenda_id+tipo]",
      state_finance_transactions:
        "id, fazenda_id, category_id, status, direction, occurred_at, source_event_id, deleted_at, [fazenda_id+status], [fazenda_id+category_id]",
    });

    // Version 18: eventos_comercial - compra/venda pecuaria estruturada detail store
    this.version(18).stores({
      event_eventos_comercial: "evento_id, fazenda_id, deleted_at",
    });

    // Version 19: Patch Fase 9 - Sociedades Pecuarias
    this.version(19).stores({
      state_sociedades_pecuarias:
        "id, fazenda_id, contraparte_id, status, deleted_at, [fazenda_id+contraparte_id], [fazenda_id+status]",
      state_sociedade_animais:
        "id, fazenda_id, sociedade_id, animal_id, status, deleted_at, [fazenda_id+sociedade_id], [fazenda_id+animal_id], [fazenda_id+status]",
    });

    // Version 20: protocolos sanitarios com etapa logica e versao fisica imutavel.
    this.version(20).stores({
      state_agenda_itens:
        "id, fazenda_id, [fazenda_id+data_prevista], [fazenda_id+status], animal_id, lote_id, protocol_item_version_id, protocol_item_logical_key, [fazenda_id+protocol_item_version_id], deleted_at",
      state_protocolos_sanitarios_itens:
        "id, fazenda_id, protocolo_id, logical_item_key, version, ativo, deleted_at, [fazenda_id+protocolo_id+logical_item_key], [fazenda_id+protocolo_id+logical_item_key+version], [fazenda_id+protocolo_id+ativo]",
      event_eventos_sanitario:
        "evento_id, fazenda_id, protocol_item_version_id, protocol_item_logical_key, deleted_at",
    });

    // Version 21: rastreabilidade sanitaria operacional estruturada.
    this.version(21).stores({
      event_eventos_sanitario:
        "evento_id, fazenda_id, produto_veterinario_id, estoque_lote_id, carencia_carne_ate, carencia_leite_ate, protocol_item_version_id, protocol_item_logical_key, deleted_at",
    });

    // Version 22: snapshots comerciais e consultas por contraparte/operacao.
    this.version(22).stores({
      event_eventos_comercial:
        "evento_id, fazenda_id, operation_type, contraparte_id, lote_id, finance_transaction_id, deleted_at, [fazenda_id+operation_type], [fazenda_id+contraparte_id]",
      state_sociedade_animais:
        "id, fazenda_id, sociedade_id, animal_id, status, deleted_at, [fazenda_id+sociedade_id], [fazenda_id+animal_id], [fazenda_id+status]",
      state_sociedades_pecuarias:
        "id, fazenda_id, contraparte_id, status, deleted_at, [fazenda_id+contraparte_id], [fazenda_id+status]",
    });

    // Version 23: cache local ProductClass v2. Apenas armazenamento local; sync/pull fica para 12E2.
    this.version(23).stores({
      catalog_sanitario_product_classes_v2:
        "id, scope, fazenda_id, deleted_at, updated_at, class_key, curation_status, automation_status, [scope+class_key], [fazenda_id+class_key]",
      catalog_sanitario_product_class_groups_v2:
        "id, scope, fazenda_id, deleted_at, updated_at, group_key, curation_status, automation_status, [scope+group_key], [fazenda_id+group_key]",
      catalog_sanitario_product_class_group_members_v2:
        "id, scope, fazenda_id, deleted_at, updated_at, group_id, class_id, [group_id+class_id]",
      catalog_sanitario_product_class_default_rules_v2:
        "id, scope, fazenda_id, deleted_at, updated_at, class_id, species_code, aptitude, curation_status, [class_id+species_code+aptitude]",
    });

    // Version 24: cache local pull-only do catalogo tecnico sanitario v2 ampliado.
    this.version(24).stores({
      catalog_sanitario_fontes_tecnicas_v2:
        "id, scope, fazenda_id, deleted_at, updated_at, kind, strength, evidence_status, [scope+kind], [fazenda_id+kind]",
      catalog_sanitario_fonte_cobertura_campos_v2:
        "id, source_id, field_key, coverage_status, deleted_at, updated_at, [source_id+field_key]",
      catalog_sanitario_produtos_v2:
        "id, deleted_at, updated_at, nome_comercial, classe, tipo_produto, status_curatorial, [classe+tipo_produto]",
      catalog_sanitario_produto_especie_autorizacao_v2:
        "id, product_id, species_code, aptitude, authorization_status, deleted_at, updated_at, [product_id+species_code+aptitude]",
      catalog_sanitario_produto_fontes_v2:
        "[product_id+source_id+field_key], product_id, source_id, field_key, created_at",
      catalog_sanitario_produto_dose_rules_v2:
        "id, product_id, species_code, aptitude, route, dose_basis, status_curatorial, deleted_at, updated_at, [product_id+species_code+aptitude]",
      catalog_sanitario_produto_carencia_rules_v2:
        "id, product_id, species_code, aptitude, applicability, status_curatorial, deleted_at, updated_at, [product_id+species_code+aptitude], [product_id+species_code+aptitude+applicability]",
    });

    // Version 25: base operacional local da Agenda Sanitaria v2.
    // Agenda/animais sao pull por fazenda; closures podem ser push controlado.
    this.version(25).stores({
      ops_sanitario_agenda_v2:
        "id, fazenda_id, status, dedup_key, client_op_id, data_programada, created_at, updated_at, deleted_at, [fazenda_id+updated_at], [fazenda_id+deleted_at], [fazenda_id+data_programada], [fazenda_id+status]",
      ops_sanitario_agenda_animais_v2:
        "[agenda_id+animal_id], agenda_id, animal_id, fazenda_id, planned_status, execution_evento_id, created_at, updated_at, [fazenda_id+animal_id], [fazenda_id+planned_status]",
      ops_sanitario_agenda_closures_v2:
        "id, fazenda_id, agenda_id, closure_type, dedup_key, client_op_id, closed_at, created_at, updated_at, deleted_at, [agenda_id+deleted_at], [fazenda_id+updated_at], [fazenda_id+deleted_at], [fazenda_id+agenda_id]",
    });

    // Version 26: cursores locais por tabela/escopo para pulls sanitarios v2.
    this.version(26).stores({
      sync_pull_cursors:
        "key, remote_table, local_store, scope, fazenda_id, last_updated_at, last_id, updated_at, [remote_table+fazenda_id]",
    });

    // Version 27: cache local pull-only dos Protocolos Sanitarios v2 importados.
    this.version(27).stores({
      catalog_sanitario_protocolos_v2:
        "id, family_code, scope, status, approval_status, deleted_at, updated_at",
      catalog_sanitario_protocolo_itens_versions_v2:
        "id, protocol_id, logical_item_key, [protocol_id+logical_item_key+version], product_requirement_kind, allows_agenda_auto, deleted_at, updated_at",
      catalog_sanitario_product_class_groups_v2:
        "id, group_key, scope, fazenda_id, curation_status, automation_status, deleted_at, updated_at, [scope+group_key], [fazenda_id+group_key]",
    });

    // Version 28: cutover local resumivel e relacao evento-animal append-only.
    this.version(28).stores({
      event_eventos_animais:
        "id, fazenda_id, evento_id, animal_id, [fazenda_id+evento_id+animal_id], [fazenda_id+animal_id]",
      sync_sanitario_v2_cutovers:
        "key, fazenda_id, contract_version, status, updated_at, [fazenda_id+contract_version]",
    });

    // Version 29: FASE 16 - Financeiro Gerencial (Blockers resolution)
    this.version(29).stores({
      state_finance_transactions:
        "id, fazenda_id, category_id, status, direction, occurred_at, source_event_id, reverses_transaction_id, deleted_at, [fazenda_id+status], [fazenda_id+category_id]",
    });

    // Version 30: F24.2C3B - obrigacoes duraveis de reconciliacao pos-ACK.
    this.version(30).stores({
      sync_reconcile_obligations:
        "key, fazenda_id, scope, generation_id, updated_at, [fazenda_id+scope]",
    });

    this.version(31)
      .stores({
        local_ownership: "key, owner_user_id, updated_at",
      })
      .upgrade((tx) =>
        tx.table("local_ownership").put({
          key: LOCAL_OWNERSHIP_KEY,
          owner_user_id: null,
          updated_at: new Date().toISOString(),
        } satisfies LocalOwnership),
      );
    // Animal→Lote cutover: invalidate old local bundles, never fabricate selectors.
    this.version(32).stores({}).upgrade(async tx => {
      const ops: Operation[] = await tx.table("queue_ops").toArray();
      const oldEvents = ops.filter(op => op.table === "eventos" && op.record?.dominio === "movimentacao" && op.record?.animal_id);
      for (const event of oldEvents) {
        const bundle = ops.filter(op => belongsToLegacyMovementBundle(op, event));
        for (const op of bundle) {
          await tx.table("queue_ops").delete(op.client_op_id);
          if (op.table === "animais" && op.before_snapshot) await tx.table("state_animais").put(op.before_snapshot);
          else if (op.table === "animais") await tx.table("state_animais").delete(event.record.animal_id);
        }
        await tx.table("event_eventos").delete(event.record.id);
        await tx.table("event_eventos_movimentacao").delete(event.record.id);
        await tx.table("queue_rejections").add({ client_tx_id: event.client_tx_id, client_op_id: event.client_op_id,
          fazenda_id: event.record.fazenda_id, table: "movement_v1", action: "INSERT",
          reason_code: "LEGACY_ANIMAL_MOVEMENT_INVALIDATED", reason_message: "Intenção local incompatível; atualizar snapshot e registrar novamente",
          created_at: new Date().toISOString() });
        const farm = event.record.fazenda_id;
        if (typeof farm === "string") await tx.table("sync_reconcile_obligations").put({
          key: `${farm}:movement-v1`, fazenda_id: farm, scope: "movement-v1", generation_id: crypto.randomUUID(),
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        });
        const remaining = await tx.table("queue_ops").where("client_tx_id").equals(event.client_tx_id).count();
        if (!remaining) await tx.table("queue_gestures").update(event.client_tx_id, { status: "REJECTED", sync_result: "REJECTED", last_error: "LEGACY_ANIMAL_MOVEMENT_INVALIDATED" });
      }
    });
    // F24.5E1: additive delivery checkpoint; never backfill or infer historical ACKs.
    this.version(33).stores({ telemetry_flush_cursors: "fazenda_id" });
    // Additive V3 collaboration caches; local segments never imply a server ACK.
    this.version(35).stores({
      ops_sanitario_participacoes: "id, fazenda_id, agenda_id, updated_at",
      ops_sanitario_participacao_operacoes: "id, fazenda_id, agenda_id, participation_id, updated_at",
      ops_sanitario_agenda_resultados: "id, fazenda_id, agenda_id, revision, updated_at",
      ops_sanitario_continuidade_solicitacoes: "id, fazenda_id, agenda_id, updated_at",
      local_sanitario_participacoes: "id, fazenda_id, agenda_id, actor_user_id, [fazenda_id+agenda_id+actor_user_id+client_id]",
    });
    // Additive pull-only provenance; no inferred links or changes to pending work.
    this.version(34).stores({
      catalog_sanitario_produto_carencia_fontes_v2:
        "[withdrawal_rule_id+source_id+field_key], withdrawal_rule_id, source_id, field_key",
    });
    // Version 36: remove índices exclusivos da geração automática sanitária.
    this.version(36).stores({
      catalog_sanitario_product_classes_v2:
        "id, scope, fazenda_id, deleted_at, updated_at, class_key, curation_status, [scope+class_key], [fazenda_id+class_key]",
      catalog_sanitario_product_class_groups_v2:
        "id, group_key, scope, fazenda_id, curation_status, deleted_at, updated_at, [scope+group_key], [fazenda_id+group_key]",
      catalog_sanitario_protocolo_itens_versions_v2:
        "id, protocol_id, logical_item_key, [protocol_id+logical_item_key+version], product_requirement_kind, deleted_at, updated_at",
    });
    // Version 37: relação pull-only N:N entre produto comercial e classe técnica.
    this.version(37).stores({
      catalog_sanitario_produto_class_links_v2:
        "id, product_id, class_id, status_curatorial, deleted_at, updated_at, [product_id+class_id]",
    });
    this.version(38).stores({
      local_animal_edit_drafts: "[user_id+fazenda_id+animal_id], fazenda_id, submission.client_tx_id",
    });
    // Copy first, then replace the old key with a non-auto key that v38 writers cannot supply.
    this.version(39).stores({
      local_animal_edit_drafts_v2: "[user_id+fazenda_id+animal_id], fazenda_id, submission.client_tx_id",
    }).upgrade(async tx => {
      const drafts = await tx.table("local_animal_edit_drafts").toArray();
      if (drafts.length) await tx.table("local_animal_edit_drafts_v2").bulkPut(drafts);
    });
    this.version(40).stores({ local_animal_edit_drafts: null });
    this.version(41).stores({ local_animal_edit_drafts: "legacy_write_blocked" });
    this.version(42).stores({ local_import_lines: "[fazenda_id+import_id+line_number], fazenda_id" });
  }
}

export const db = new OfflineDB();
