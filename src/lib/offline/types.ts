import type {
  AnimalBreedEnum,
  ReproductionBullReferenceEnum,
  ReproductionTechniqueEnum,
} from "@/lib/animals/catalogs";
import type { AnimalSpeciesEnum } from "@/lib/animals/species";
import type {
  CommercialOperationCalculationStatus,
  CommercialOperationIssue,
  CommercialOperationScope,
  CommercialOperationType,
} from "@/lib/comercial/commercialOperation";

// =========================================================
// ENUMS baseados no schema do banco de dados
// =========================================================

// Sync & Operations
export type GestureStatus =
  | "PENDING"
  | "SYNCING"
  | "DONE"
  | "ERROR"
  | "SYNCED"
  | "REJECTED";
export type GestureSyncResult =
  | "APPLIED"
  | "APPLIED_ALTERED"
  | "REJECTED"
  | "ERROR";
export type OpAction = "INSERT" | "UPDATE" | "DELETE";
export type SanitarioSyncV2Command =
  | "manage_agenda"
  | "create_agenda"
  | "replace_agenda_animals"
  | "apply_factual_core"
  | "death_participant"
  | "close_agenda"
  | "reschedule_agenda";
export type SanitarioSyncV2ResultStatus =
  | "APPLIED"
  | "RETRYABLE"
  | "REJECTED"
  | "CONFLICT"
  | "BLOCKED_DEPENDENCY";
export type OperationQueueSyncState =
  | "PENDING"
  | "RETRYABLE"
  | "REJECTED"
  | "RECONCILE"
  | "BLOCKED_DEPENDENCY";
export type SanitarioV2CutoverStatus =
  | "PREPARED"
  | "APPLYING"
  | "APPLIED"
  | "FAILED";

// Farm & User Management
export type FarmRoleEnum = "cowboy" | "manager" | "owner";
export type ThemeEnum = "system" | "light" | "dark";
export type FarmInviteStatusEnum =
  | "pending"
  | "accepted"
  | "rejected"
  | "cancelled";

// Animal & Lote
export type SexoEnum = "M" | "F";
export type AnimalStatusEnum = "ativo" | "vendido" | "morto" | "retirado";

// Cause of death enum for óbito events
export type CausaObitoEnum = "doenca" | "acidente" | "predador" | "outro";
export type LoteStatusEnum = "ativo" | "inativo";
export type PapelMachoEnum = "reprodutor" | "rufiao";
export type DestinoProdutivoAnimalEnum =
  | "reprodutor"
  | "rufiao"
  | "engorda"
  | "abate"
  | "venda"
  | "descarte";
export type CategoriaZootecnicaCanonicaEnum =
  | "bezerra"
  | "novilha"
  | "vaca"
  | "bezerro"
  | "garrote"
  | "boi_terminacao"
  | "touro";
export type FaseVeterinariaEnum =
  | "neonatal"
  | "pre_desmama"
  | "pos_desmama"
  | "pre_pubere"
  | "pubere"
  | "gestante"
  | "puerperio";
export type EstadoProdutivoReprodutivoEnum =
  | "vazia"
  | "prenhe"
  | "pre_parto_imediato"
  | "seca"
  | "recem_parida"
  | "lactacao"
  | "inteiro"
  | "castrado"
  | "reprodutor"
  | "terminacao";
export type AnimalLifeStageEnum =
  | "cria_neonatal"
  | "cria_aleitamento"
  | "desmamado"
  | "recria"
  | "garrote"
  | "novilha"
  | "vaca_adulta"
  | "touro"
  | "boi_adulto"
  | "terminacao";
export type StatusReprodutivoMachoEnum =
  | "candidato"
  | "apto"
  | "suspenso"
  | "inativo";
export type ModoTransicaoEstagioEnum = "automatico" | "manual" | "hibrido";
export type OrigemEnum =
  | "nascimento"
  | "compra"
  | "doacao"
  | "arrendamento"
  | "sociedade";

// Contrapartes
export type ContraparteTipoEnum = "pessoa" | "empresa";

// Fazenda - Localização e Produção (migration 0016)
export type EstadoUFEnum =
  | "AC"
  | "AL"
  | "AP"
  | "AM"
  | "BA"
  | "CE"
  | "DF"
  | "ES"
  | "GO"
  | "MA"
  | "MT"
  | "MS"
  | "MG"
  | "PA"
  | "PB"
  | "PR"
  | "PE"
  | "PI"
  | "RJ"
  | "RN"
  | "RS"
  | "RO"
  | "RR"
  | "SC"
  | "SP"
  | "SE"
  | "TO";
export type TipoProducaoEnum = "corte" | "leite" | "mista";
export type SistemaManejoEnum =
  | "confinamento"
  | "semi_confinamento"
  | "pastagem";
export type TipoPastoEnum = "nativo" | "cultivado" | "integracao" | "degradado";

// Eventos & Agenda
export type DominioEnum =
  | "sanitario"
  | "alerta_sanitario"
  | "conformidade"
  | "comercial"
  | "pesagem"
  | "nutricao"
  | "movimentacao"
  | "pastagem"
  | "reproducao"
  | "financeiro"
  | "obito"
  | "ecc";
export type AgendaStatusEnum = "agendado" | "concluido" | "cancelado";
export type AgendaSourceKindEnum = "manual" | "automatico";
export type SanitarioTipoEnum = "vacinacao" | "vermifugacao" | "medicamento";
export type SanitarioCasoTipoEnum = "notificavel" | "clinico";
export type SanitarioCasoStatusEnum =
  | "aberto"
  | "em_acompanhamento"
  | "encerrado"
  | "cancelado";
export type PastoAvaliacaoMomentoEnum = "entrada" | "saida" | "ronda";
export type PastoCoberturaSoloEnum = "excelente" | "media" | "ruim";
export type PastoInvasorasNivelEnum = "nenhuma" | "leve" | "moderada" | "alta";
export type PastoFezesScoreEnum =
  | "aneladas"
  | "ressecadas_empilhadas"
  | "liquidas";
export type PastoAguaStatusEnum = "limpo" | "sujo" | "nivel_baixo" | "seco";
export type SuplementoUnidadeEnum = "kg" | "sacos";
export type SanitaryOfficialScopeEnum = "federal" | "estadual";
export type SanitaryOfficialAptidaoEnum = "corte" | "leite" | "misto" | "all";
export type SanitaryOfficialSistemaEnum =
  | "extensivo"
  | "semi_intensivo"
  | "intensivo"
  | "all";
export type SanitaryOfficialLegalStatusEnum =
  | "obrigatorio"
  | "recomendado"
  | "boa_pratica";
export type SanitaryOfficialAreaEnum =
  | "vacinacao"
  | "parasitas"
  | "medicamentos"
  | "biosseguranca"
  | "nutricao"
  | "sustentabilidade"
  | "notificacao";
export type SanitaryOfficialTriggerTypeEnum =
  | "idade"
  | "sexo"
  | "entrada"
  | "movimento"
  | "calendario"
  | "risco"
  | "uso_produto";
export type FazendaSanitaryCalendarModeEnum =
  | "minimo_legal"
  | "tecnico_recomendado"
  | "completo";
export type FazendaSanitaryRiskLevelEnum = "baixo" | "medio" | "alto";
export type ReproTipoEnum =
  | "cobertura"
  | "IA"
  | "diagnostico"
  | "parto"
  | "aborto";
export type FinanceiroTipoEnum = "compra" | "venda";
export type FinanceCategoryTipoEnum =
  | "receita"
  | "custo_variavel"
  | "custo_fixo"
  | "investimento";
export type FinanceCategoryGrupoEnum =
  | "venda_animais"
  | "compra_animais"
  | "sanidade"
  | "nutricao"
  | "mao_obra"
  | "combustivel"
  | "manutencao"
  | "arrendamento"
  | "infraestrutura"
  | "reproducao"
  | "administrativo"
  | "outros";
export type FinanceTransactionDirectionEnum = "entrada" | "saida";
export type FinanceTransactionStatusEnum =
  | "previsto"
  | "realizado"
  | "cancelado";
export type FinanceTransactionCentroCustoTipoEnum =
  | "fazenda"
  | "animal"
  | "lote"
  | "pasto";
export type FinanceTransactionRateioMetodoEnum =
  | "direto"
  | "por_cabeca"
  | "por_peso_vivo"
  | "por_dias"
  | "por_area";
export type FinanceTransactionOrigemEnum =
  | "manual"
  | "evento_financeiro"
  | "insumo_movimentacao"
  | "compra_animal"
  | "venda_animal"
  | "estorno";
export type InsumoTipoEnum = "sanitario" | "nutricional" | "outro";
export type InsumoUnidadeBaseEnum = "ml" | "l" | "g" | "kg" | "un" | "dose";
export type InsumoUnidadeCompraEnum =
  | "frasco"
  | "saco"
  | "bombona"
  | "caixa"
  | "unidade"
  | "dose"
  | "outro";
export type InsumoLoteStatusEnum =
  | "ativo"
  | "esgotado"
  | "vencido"
  | "bloqueado";
export type InsumoMovimentacaoTipoEnum =
  | "entrada"
  | "ajuste_positivo"
  | "ajuste_negativo"
  | "consumo_sanitario"
  | "consumo_nutricao"
  | "perda"
  | "transferencia_entrada"
  | "transferencia_saida";
export type InsumoMovimentacaoSourceDominioEnum =
  | "sanitario"
  | "nutricao"
  | "pastagem";
export type PilotMetricStatus = "info" | "success" | "error";
export type PilotMetricEventName =
  | "page_view"
  | "import_completed"
  | "report_exported"
  | "report_printed"
  | "sync_success"
  | "sync_rejected"
  | "sync_error"
  | "sync_backlog";

// =========================================================
// CORE ENTITIES (State Tables)
// =========================================================

export interface Fazenda {
  id: string;
  nome: string;
  codigo: string | null;
  municipio: string | null;
  timezone: string;
  metadata: Record<string, unknown>;

  // Campos adicionados em migration 0016
  estado: EstadoUFEnum | null;
  cep: string | null;
  area_total_ha: number | null;
  tipo_producao: TipoProducaoEnum | null;
  sistema_manejo: SistemaManejoEnum | null;
  benfeitorias: Record<string, unknown>;

  created_by: string | null;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;

  // System fields
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Animal {
  id: string;
  fazenda_id: string;
  identificacao: string;
  sexo: SexoEnum;
  status: AnimalStatusEnum;
  lote_id: string | null;

  // Campos de rastreabilidade e genealogia
  data_nascimento: string | null;
  data_entrada: string | null;
  data_saida: string | null;
  pai_id: string | null;
  mae_id: string | null;

  // Campos opcionais de identificação
  nome: string | null;
  rfid: string | null;

  // Campos adicionados na Fase 2
  especie: AnimalSpeciesEnum | null;
  origem: OrigemEnum | null;
  raca: AnimalBreedEnum | null;

  // Campos específicos para machos
  papel_macho: PapelMachoEnum | null;
  habilitado_monta: boolean;

  // Observações e payload
  observacoes: string | null;
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;

  // Campos de sistema
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** Última revisão remota conhecida; nunca é incrementada pelo device. */
  revision?: number;
  movement_version?: string | number;
  movement_head_event_id?: string | null;
}

export interface Lote {
  id: string;
  fazenda_id: string;
  nome: string;
  status: LoteStatusEnum;
  pasto_id: string | null;
  touro_id: string | null;

  observacoes: string | null;
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;

  // Campos de sistema
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Benfeitoria {
  quantidade?: number;
  tipo?: string;
  capacidade?: number;
  unidade_capacidade?: string;
  estado?: "otimo" | "bom" | "regular" | "ruim";
  observacoes?: string;
  outros_detalhes?: Record<string, unknown>;
}

export interface InfraestruturaPasto {
  cochos?: Benfeitoria;
  bebedouros?: Benfeitoria;
  saleiros?: Benfeitoria;
  cerca?: Benfeitoria & { comprimento_metros?: number };
  outras?: Record<string, Benfeitoria>;

  /**
   * Compatibilidade legado.
   * Não usar em novos formulários.
   * Não renderizar como infraestrutura ativa do pasto.
   */
  curral?: Benfeitoria & {
    area_metros?: number;
    possui_balanca?: boolean;
    possui_brete?: boolean;
  };
}

export interface Pasto {
  id: string;
  fazenda_id: string;
  nome: string;
  area_ha: number | null;
  capacidade_ua: number | null;
  tipo_pasto: TipoPastoEnum; // Legado mantido por compatibilidade
  tipo_area: string | null;
  forrageira_nome: string | null;
  forrageira_genero: string | null;
  forrageira_cultivar: string | null;
  altura_entrada_alvo_cm: number | null;
  altura_saida_alvo_cm: number | null;
  capacidade_ua_alvo: number | null;
  infraestrutura: InfraestruturaPasto;
  observacoes: string | null;
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;

  // Campos de sistema
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type PastoOcupacaoStatusEnum = "aberta" | "fechada" | "cancelada";

export interface PastoOcupacao {
  id: string;
  fazenda_id: string;
  pasto_id: string;
  lote_id: string;
  entrada_em: string;
  saida_em: string | null;
  entrada_evento_id: string | null;
  saida_evento_id: string | null;
  animais_inicio: number | null;
  animais_fim: number | null;
  ua_inicio: number | null;
  ua_fim: number | null;
  status: PastoOcupacaoStatusEnum;
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;

  // Campos de sistema
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// FASE 9 (Patch): Sociedade Pecuária
export type SociedadePecuariaStatus = "ativa" | "encerrada" | "suspensa";
export type SociedadePecuariaRegra =
  | "fazenda"
  | "parceiro"
  | "proporcional"
  | "manual";

export interface SociedadePecuaria {
  id: string;
  fazenda_id: string;
  contraparte_id: string;
  nome: string;
  status: SociedadePecuariaStatus;
  data_inicio: string; // 'YYYY-MM-DD'
  data_fim: string | null; // 'YYYY-MM-DD'
  percentual_fazenda: number;
  percentual_parceiro: number;
  regra_custos: SociedadePecuariaRegra;
  regra_perdas: SociedadePecuariaRegra;
  regra_receita: SociedadePecuariaRegra;
  observacoes: string | null;
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at?: string;

  // Campos de sistema
  created_at?: string;
  updated_at?: string;
  deleted_at: string | null;
}

export type SociedadeAnimalStatus = "ativo" | "encerrado";

export interface SociedadeAnimal {
  id: string;
  fazenda_id: string;
  sociedade_id: string;
  animal_id: string;
  data_entrada: string; // 'YYYY-MM-DD'
  data_saida: string | null; // 'YYYY-MM-DD'
  status: SociedadeAnimalStatus;
  motivo_saida: string | null;
  observacoes: string | null;
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at?: string;

  // Campos de sistema
  created_at?: string;
  updated_at?: string;
  deleted_at: string | null;
}

// LEGACY FASE 2.2: Sociedade de Animais (Deprecated in Patch Fase 9)
export interface AnimaisSociedade {
  id: string;
  fazenda_id: string;
  animal_id: string;
  contraparte_id: string;
  percentual: number | null;
  inicio: string; // 'YYYY-MM-DD'
  fim: string | null; // 'YYYY-MM-DD'
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at?: string;

  // Campos de sistema
  created_at?: string;
  updated_at?: string;
  deleted_at: string | null;
}

// FASE 2.3: Categorias Zootécnicas
export interface CategoriaZootecnica {
  id: string;
  fazenda_id: string;
  nome: string;
  sexo: SexoEnum | null;
  aplica_ambos: boolean;
  idade_min_dias: number | null;
  idade_max_dias: number | null;
  ativa: boolean;
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Operation {
  /** Original optimistic effects retained for safe reconciliation of a calf command. */
  calf_journey_local_ops?: readonly Pick<Operation, "table" | "record" | "command_digest" | "expected_revision">[];
  calf_journey_local_snapshot?: Record<string, unknown>;
  calf_journey_result?: SyncOperationResult;
  /** Original canonical receipt, installed atomically with a reconciliation obligation. */
  sanitary_receipt?: SyncOperationResult;
  client_op_id: string;
  client_tx_id: string;
  op_order?: number;
  table: string;
  action: OpAction;
  /**
   * Generic record data. Shape depends on the target table.
   * Cannot be more specific without breaking operation flexibility.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  record: any;
  /**
   * Pre-modification snapshot for rollback.
   * Stored as-is from Dexie for idempotent rollback.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  before_snapshot?: any;
  /** Revisão remota capturada quando uma mutação state protegida foi criada. */
  expected_revision?: number;
  movement_group?: string;
  death_cancel?: { animal_id: string; event_id: string };
  death_state?: { animal_id: string; event_id: string };
  command_digest?: string;
  movement_result?: SyncOperationResult;
  reproduction_result?: SyncOperationResult;
  reproduction_projection_event_id?: string;
  reproduction_predecessors?: { client_tx_id: string; client_op_id: string; event_id: string }[];
  reproduction_legacy?: boolean;
  reproduction_local_agendas?: { agenda: SanitarioAgendaLocalV2; animal: SanitarioAgendaAnimalLocalV2; queueOp: Omit<Operation, "reproduction_local_agendas"> | null }[];
  reproduction_local_calves?: { table: string; action: OpAction; client_op_id: string; client_tx_id: string; record: Record<string, unknown>; created_at: string }[];
  movement_effective_result?: string;
  movement_effective_decision?: Record<string, unknown>;
  /** Canonical sanitario_v2 identity returned by sync-batch. */
  domain_op_id?: string;
  /** Per-operation retry/blocking state; fields are intentionally not indexed. */
  sync_state?: OperationQueueSyncState;
  retry_count?: number;
  next_attempt_at?: string;
  blocked_reason?: string;
  created_at: string;
}

/**
 * OperationInput is used when creating gestures.
 * The fields client_op_id, client_tx_id, and created_at
 * are automatically added by createGesture().
 */
export type OperationInput = Omit<
  Operation,
  "client_op_id" | "client_tx_id" | "created_at"
>;

// =========================================================
// USER & MEMBERSHIP ENTITIES
// =========================================================

export interface UserProfile {
  user_id: string;
  display_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  locale: string;
  timezone: string;
  can_create_farm: boolean;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;

  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface UserSettings {
  user_id: string;
  theme: ThemeEnum;
  date_format: string;
  number_format: string;
  notifications: {
    enabled: boolean;
    agenda_reminders: boolean;
    days_before: number[];
    quiet_hours: { start: string; end: string } | null;
    sanitary_critical?: boolean;
    sanitary_mandatory?: boolean;
    sanitary_upcoming?: boolean;
    sanitary_followups?: boolean;
  };
  sync_prefs: {
    wifi_only: boolean;
    background_sync: boolean;
    max_batch_size: number;
  };
  active_fazenda_id: string | null;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;

  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface UserFazenda {
  user_id: string;
  fazenda_id: string;
  role: FarmRoleEnum;
  is_primary: boolean;
  invited_by: string | null;
  accepted_at: string | null;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;

  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface FarmInvite {
  id: string;
  fazenda_id: string;
  invited_by: string;
  email: string | null;
  phone: string | null;
  role: FarmRoleEnum;
  status: FarmInviteStatusEnum;
  token: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface InvitePreview {
  fazenda_id: string;
  fazenda_nome: string;
  role: FarmRoleEnum;
  inviter_display_name: string;
  status: FarmInviteStatusEnum;
  expires_at: string;
}

// =========================================================
// AGENDA & PROTOCOL ENTITIES
// =========================================================

export interface AgendaItem {
  id: string;
  fazenda_id: string;
  dominio: DominioEnum;
  tipo: string;
  status: AgendaStatusEnum;
  data_prevista: string;
  animal_id: string | null;
  lote_id: string | null;

  dedup_key: string | null;
  source_kind: AgendaSourceKindEnum;
  source_ref: Record<string, unknown> | null;
  source_client_op_id: string | null;
  source_tx_id: string | null;
  source_evento_id: string | null;

  protocol_item_version_id: string | null;
  protocol_item_logical_key?: string | null;
  protocol_item_version?: number | null;
  protocol_item_code?: string | null;
  interval_days_applied: number | null;

  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Contraparte {
  id: string;
  fazenda_id: string;
  tipo: ContraparteTipoEnum;
  nome: string;
  documento: string | null;
  telefone: string | null;
  email: string | null;
  endereco: string | null;
  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ProtocoloSanitario {
  id: string;
  fazenda_id: string;
  nome: string;
  descricao: string | null;
  ativo: boolean;
  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ProtocoloSanitarioItem {
  id: string;
  fazenda_id: string;
  protocolo_id: string;
  logical_item_key?: string;
  item_code?: string | null;
  version: number;
  ativo?: boolean;
  superseded_by_id?: string | null;
  superseded_at?: string | null;

  tipo: SanitarioTipoEnum;
  produto: string;
  intervalo_dias: number;
  dose_num: number | null;
  gera_agenda: boolean;

  dedup_template: string | null;
  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ProdutoVeterinarioCatalogEntry {
  id: string;
  nome: string;
  categoria: string | null;
  created_at: string;
  updated_at: string;
}

export interface CatalogoProtocoloOficial {
  id: string;
  slug: string;
  nome: string;
  versao: number;
  escopo: SanitaryOfficialScopeEnum;
  uf: EstadoUFEnum | null;
  aptidao: SanitaryOfficialAptidaoEnum;
  sistema: SanitaryOfficialSistemaEnum;
  status_legal: SanitaryOfficialLegalStatusEnum;
  base_legal_json: Record<string, unknown>;
  payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface CatalogoProtocoloOficialItem {
  id: string;
  template_id: string;
  area: SanitaryOfficialAreaEnum;
  codigo: string;
  categoria_animal: string | null;
  gatilho_tipo: SanitaryOfficialTriggerTypeEnum;
  gatilho_json: Record<string, unknown>;
  frequencia_json: Record<string, unknown>;
  requires_vet: boolean;
  requires_gta: boolean;
  carencia_regra_json: Record<string, unknown>;
  gera_agenda: boolean;
  payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface CatalogoDoencaNotificavel {
  codigo: string;
  nome: string;
  especie_alvo: string | null;
  tipo_notificacao: string;
  sinais_alerta_json: Record<string, unknown>;
  acao_imediata_json: Record<string, unknown>;
  base_legal_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export type SanitarioProductClassScopeV2 = "global" | "tenant";
export type SanitarioProtocolScopeLocalV2 = "global" | "pack" | "fazenda";
export type SanitarioProductClassSpeciesV2 = "bovino" | "bubalino";
export type SanitarioProductClassAptitudeV2 =
  | "corte"
  | "leite"
  | "mista"
  | "all";
export type SanitarioProductClassCurationStatusV2 =
  | "candidate"
  | "needs_review"
  | "approved_for_catalog"
  | "blocked"
  | "archived";
export type SanitarioProductClassProductTypeV2 =
  | "vacina"
  | "antiparasitario"
  | "antibiotico"
  | "anti_inflamatorio"
  | "hormonio"
  | "diagnostico"
  | "outro";
export type SanitarioExecutionProductPolicyLocalV2 =
  | "required_at_execution"
  | "required_at_agenda"
  | "not_required";

export interface SanitarioProductClassLocalV2 {
  id: string;
  fazenda_id: string | null;
  scope: SanitarioProductClassScopeV2;
  class_key: string;
  name: string;
  product_type: SanitarioProductClassProductTypeV2;
  product_subtype: string | null;
  target_condition: string | null;
  species_scope: SanitarioProductClassSpeciesV2[];
  curation_status: SanitarioProductClassCurationStatusV2;
  limitations: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProductClassGroupLocalV2 {
  id: string;
  fazenda_id: string | null;
  scope: SanitarioProductClassScopeV2;
  group_key: string;
  name: string;
  requires_mv_for_other_class: boolean;
  curation_status: SanitarioProductClassCurationStatusV2;
  limitations: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProductClassGroupMemberLocalV2 {
  id: string;
  fazenda_id: string | null;
  scope: SanitarioProductClassScopeV2;
  group_id: string;
  class_id: string;
  is_allowed: boolean;
  requires_mv_override: boolean | null;
  limitations: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProdutoClassLinkLocalV2 {
  id: string;
  product_id: string;
  class_id: string;
  status_curatorial: SanitarioTechnicalCuratorialStatusV2;
  source_refs: Array<Record<string, unknown> | string>;
  limitations: Array<Record<string, unknown> | string>;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProductClassDefaultRuleLocalV2 {
  id: string;
  fazenda_id: string | null;
  scope: SanitarioProductClassScopeV2;
  class_id: string;
  species_code: SanitarioProductClassSpeciesV2;
  aptitude: SanitarioProductClassAptitudeV2;
  dose_rule: Record<string, unknown> | null;
  route_rule: Record<string, unknown> | null;
  withdrawal_rule: Record<string, unknown> | null;
  execution_product_policy: SanitarioExecutionProductPolicyLocalV2;
  can_validate_execution: boolean;
  requires_executed_product_for_withdrawal: boolean;
  source_refs: Array<Record<string, unknown>>;
  limitations: string[];
  metadata: Record<string, unknown>;
  curation_status: SanitarioProductClassCurationStatusV2;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProtocoloLocalV2 {
  id: string;
  family_code: string;
  name: string;
  scope: SanitarioProtocolScopeLocalV2;
  fazenda_id: string | null;
  species_scope: Record<string, unknown> | unknown[];
  jurisdiction_scope: Record<string, unknown>;
  legal_status: string;
  version: number;
  status: string;
  source_refs_snapshot: Array<Record<string, unknown> | string>;
  approval_status: string;
  created_by?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProtocoloItemVersionLocalV2 {
  id: string;
  protocol_id: string;
  logical_item_key: string;
  version: number;
  item_status: string;
  action_type: string;
  product_requirement_kind: string;
  product_id: string | null;
  product_class: string | null;
  product_class_group_id: string | null;
  eligibility_rule: Record<string, unknown>;
  operational_window_rule: Record<string, unknown>;
  dose_rule: Record<string, unknown> | null;
  route_rule: Record<string, unknown> | null;
  booster_rule: Record<string, unknown> | null;
  species_authorization: Array<Record<string, unknown> | string>;
  source_refs_by_field: Record<string, unknown>;
  limitations: Array<Record<string, unknown> | string>;
  snapshot_template: Record<string, unknown>;
  requires_mv_responsavel: boolean;
  status: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type SanitarioTechnicalSourceScopeV2 = "global" | "fazenda";
export type SanitarioTechnicalSourceKindV2 =
  | "norma_oficial"
  | "bula"
  | "registro_produto"
  | "bibliografia"
  | "guideline_apoio"
  | "mv_responsavel";
export type SanitarioTechnicalSourceStrengthV2 = "forte" | "apoio" | "fraca";
export type SanitarioTechnicalEvidenceStatusV2 =
  | "SIM_BULA"
  | "SIM_NORMA"
  | "SIM_COMPOSICAO_FABRICANTE"
  | "PRECISA_VALIDAR"
  | "NAO_AUTORIZADO"
  | "EXTRAPOLADO";
export type SanitarioTechnicalSourceCoverageStatusV2 =
  | "covers"
  | "partially_covers"
  | "does_not_cover";
export type SanitarioTechnicalCuratorialStatusV2 =
  | "ativo"
  | "precisa_validar"
  | "bloqueado"
  | "arquivado";
export type SanitarioTechnicalSpeciesCodeV2 = "bovino" | "bubalino" | "outro";
export type SanitarioTechnicalAptitudeV2 = "corte" | "leite" | "mista" | "all";
export type SanitarioTechnicalDoseBasisV2 = "animal" | "kg_peso_vivo" | "dose";
export type SanitarioTechnicalWithdrawalApplicabilityV2 =
  | "period"
  | "zero"
  | "not_applicable"
  | "unknown"
  | "not_permitted";

export interface SanitarioFonteTecnicaLocalV2 {
  id: string;
  source_key?: string | null;
  kind: SanitarioTechnicalSourceKindV2;
  scope: SanitarioTechnicalSourceScopeV2;
  fazenda_id: string | null;
  title: string;
  issuer: string | null;
  version: string | null;
  published_at: string | null;
  accessed_at: string | null;
  url: string | null;
  jurisdiction_country: string | null;
  jurisdiction_uf: EstadoUFEnum | null;
  jurisdiction_zone: string | null;
  strength: SanitarioTechnicalSourceStrengthV2;
  evidence_status: SanitarioTechnicalEvidenceStatusV2;
  limitations: Array<Record<string, unknown> | string>;
  metadata: Record<string, unknown>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioFonteCoberturaCampoLocalV2 {
  id: string;
  source_id: string;
  field_key: string;
  coverage_status: SanitarioTechnicalSourceCoverageStatusV2;
  notes: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProdutoLocalV2 {
  id: string;
  nome_comercial: string;
  fabricante: string | null;
  registro_orgao: string | null;
  registro_numero: string | null;
  classe: string;
  principio_ativo: string | null;
  tipo_produto: string;
  apresentacao: string | null;
  status_curatorial: SanitarioTechnicalCuratorialStatusV2;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProdutoEspecieAutorizacaoLocalV2 {
  id: string;
  product_id: string;
  species_code: SanitarioTechnicalSpeciesCodeV2;
  authorization_status: SanitarioTechnicalEvidenceStatusV2;
  aptitude: SanitarioTechnicalAptitudeV2;
  sexo: string | null;
  idade_min_dias: number | null;
  idade_max_dias: number | null;
  lactacao_permitida: boolean | null;
  gestacao_permitida: boolean | null;
  requires_mv_responsavel: boolean;
  limitations: Array<Record<string, unknown> | string>;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProdutoFonteLocalV2 {
  product_id: string;
  source_id: string;
  field_key: string;
  created_at: string;
}

export interface SanitarioProdutoCarenciaFonteLocalV2 {
  withdrawal_rule_id: string;
  source_id: string;
  field_key: string;
  created_at: string;
}

export interface SanitarioProdutoDoseRuleLocalV2 {
  id: string;
  product_id: string;
  species_code: SanitarioTechnicalSpeciesCodeV2 | null;
  aptitude: SanitarioTechnicalAptitudeV2 | null;
  route: string;
  dose_quantity: number;
  dose_unit: string;
  dose_basis: SanitarioTechnicalDoseBasisV2;
  min_weight_kg: number | null;
  max_weight_kg: number | null;
  limitations: Array<Record<string, unknown> | string>;
  status_curatorial: SanitarioTechnicalCuratorialStatusV2;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioProdutoCarenciaRuleLocalV2 {
  id: string;
  product_id: string;
  species_code: SanitarioTechnicalSpeciesCodeV2;
  aptitude: SanitarioTechnicalAptitudeV2;
  route: string | null;
  dose_basis: SanitarioTechnicalDoseBasisV2 | null;
  meat_days: number | null;
  milk_days: number | null;
  milk_hours: number | null;
  applicability: SanitarioTechnicalWithdrawalApplicabilityV2;
  zero_requires_explicit_source: boolean;
  valid_from: string | null;
  valid_until: string | null;
  status_curatorial: SanitarioTechnicalCuratorialStatusV2;
  limitations: Array<Record<string, unknown> | string>;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type SanitarioAgendaV2Status =
  | "programada"
  | "conflito_local"
  | "executada"
  | "fechada"
  | "cancelada"
  | "dispensada";
export type SanitarioAgendaAnimalV2Status =
  | "planejado"
  | "executado"
  | "nao_executado";
export type SanitarioAgendaClosureV2Type =
  | "executed_with_event"
  | "partially_executed_with_event"
  | "closed_without_execution"
  | "cancelled"
  | "dismissed";

export interface SanitarioAgendaLocalV2 {
  strategic_cycle_year_v1?: number | null;
  strategic_family_v1?: string | null;
  strategic_stage_v1?: string | null;
  closing_barrier?: { barrier_id: string; snapshot: Record<string, unknown>; not_executed: { animal_id: string; reason: string }[] } | null;
  result_revision?: number;
  operational_revision?: number;
  obrigacao_origem_agenda_id?: string | null;
  id: string;
  fazenda_id: string;
  status: SanitarioAgendaV2Status;
  dedup_key: string;
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  source_demand_key: string | null;
  preview_group_id: string | null;
  protocolo_id: string | null;
  protocol_item_version_id: string | null;
  protocol_item_snapshot: Record<string, unknown>;
  janela_inicio: string;
  janela_fim: string | null;
  data_programada: string;
  lote_id: string | null;
  produto_veterinario_id: string | null;
  produto_snapshot: Record<string, unknown>;
  produto_classe: string | null;
  acao_sanitaria: string;
  execution_evento_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  revision?: number;
  contract_version?: number;
  domain_op_id?: string | null;
}

export interface SanitarioAgendaAnimalLocalV2 {
  obrigacao_origem_agenda_id?: string | null;
  agenda_id: string;
  fazenda_id: string;
  animal_id: string;
  planned_status: SanitarioAgendaAnimalV2Status;
  execution_evento_id: string | null;
  not_executed_reason: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SanitarioAgendaCreateDraftV2 {
  agenda: Omit<
    SanitarioAgendaLocalV2,
    | "fazenda_id"
    | "client_id"
    | "client_op_id"
    | "client_tx_id"
    | "client_recorded_at"
    | "server_received_at"
    | "created_at"
    | "updated_at"
    | "revision"
    | "contract_version"
    | "domain_op_id"
  >;
  animal_id: string;
  animal_metadata: Record<string, unknown>;
}

export interface EventoAnimalLocalV2 {
  id: string;
  fazenda_id: string;
  evento_id: string;
  animal_id: string;
  created_at: string;
}

export interface SanitarioV2CutoverManifest {
  key: string;
  fazenda_id: string;
  contract_version: number;
  status: SanitarioV2CutoverStatus;
  prepared_at: string;
  applying_at: string | null;
  applied_at: string | null;
  failed_at: string | null;
  last_error: string | null;
  updated_at: string;
}

export interface SanitarioAgendaClosureLocalV2 {
  id: string;
  fazenda_id: string;
  agenda_id: string;
  closure_type: SanitarioAgendaClosureV2Type;
  dedup_key: string;
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  closed_at: string;
  closed_by: string | null;
  execution_evento_id: string | null;
  reason: string | null;
  partial_payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface FazendaSanidadeConfig {
  fazenda_id: string;
  uf: EstadoUFEnum | null;
  aptidao: SanitaryOfficialAptidaoEnum;
  sistema: SanitaryOfficialSistemaEnum;
  zona_raiva_risco: FazendaSanitaryRiskLevelEnum;
  pressao_carrapato: FazendaSanitaryRiskLevelEnum;
  pressao_helmintos: FazendaSanitaryRiskLevelEnum;
  modo_calendario: FazendaSanitaryCalendarModeEnum;
  payload: Record<string, unknown>;

  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Insumo {
  id: string;
  fazenda_id: string;
  nome: string;
  tipo: InsumoTipoEnum;
  categoria: string | null;
  produto_veterinario_id: string | null;
  sanitario_produto_v2_id: string | null;
  unidade_base: InsumoUnidadeBaseEnum;
  ativo: boolean;
  principio_ativo?: string | null;
  concentracao?: string | null;
  carencia_carne_dias?: number | null;
  carencia_leite_dias?: number | null;
  payload: Record<string, unknown>;

  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface InsumoApresentacao {
  id: string;
  fazenda_id: string;
  insumo_id: string;
  nome: string;
  unidade_compra: InsumoUnidadeCompraEnum;
  quantidade_base: number;
  unidade_base: InsumoUnidadeBaseEnum;
  codigo_barras: string | null;
  fabricante: string | null;
  payload: Record<string, unknown>;

  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface InsumoLote {
  id: string;
  fazenda_id: string;
  insumo_id: string;
  apresentacao_id: string | null;
  identificacao_lote: string | null;
  validade: string | null;
  fabricante: string | null;
  local_armazenamento: string | null;
  quantidade_inicial_base: number;
  saldo_atual_base: number;
  unidade_base: InsumoUnidadeBaseEnum;
  status: InsumoLoteStatusEnum;
  custo_total?: number | null;
  custo_unitario?: number | null;
  payload: Record<string, unknown>;

  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface InsumoMovimentacao {
  /** Only stored in Dexie when retry already debited the local lot. */
  local_stock_reserved?: true;
  id: string;
  fazenda_id: string;
  insumo_id: string;
  insumo_lote_id: string;
  tipo: InsumoMovimentacaoTipoEnum;
  quantidade_base: number;
  unidade_base: InsumoUnidadeBaseEnum;
  occurred_at: string;
  source_evento_id: string | null;
  source_evento_dominio: InsumoMovimentacaoSourceDominioEnum | null;
  animal_id: string | null;
  rebanho_lote_id: string | null;
  pasto_id: string | null;
  observacoes: string | null;
  custo_unitario_snapshot?: number | null;
  custo_total_snapshot?: number | null;
  payload: Record<string, unknown>;
  domain_op_id?: string | null;

  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface FinanceCategory {
  id: string;
  fazenda_id: string;
  nome: string;
  tipo: FinanceCategoryTipoEnum;
  grupo: FinanceCategoryGrupoEnum;
  slug: string;
  is_default: boolean;
  ativo: boolean;
  observacoes: string | null;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface FinanceTransaction {
  id: string;
  fazenda_id: string;
  occurred_at: string;
  competence_date: string | null;
  due_date: string | null;
  paid_at: string | null;
  direction: FinanceTransactionDirectionEnum;
  status: FinanceTransactionStatusEnum;
  category_id: string;
  valor_total: number;
  quantidade: number | null;
  unidade: string | null;
  valor_unitario: number | null;
  contraparte_id: string | null;
  animal_id: string | null;
  lote_id: string | null;
  pasto_id: string | null;
  centro_custo_tipo: FinanceTransactionCentroCustoTipoEnum | null;
  centro_custo_id: string | null;
  rateio_metodo: FinanceTransactionRateioMetodoEnum | null;
  origem: FinanceTransactionOrigemEnum | null;
  source_event_id: string | null;
  source_inventory_movement_id: string | null;
  observacoes: string | null;
  reverses_transaction_id?: string | null;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface SanitarioCaso {
  id: string;
  fazenda_id: string;
  animal_id: string;
  tipo: SanitarioCasoTipoEnum;
  status: SanitarioCasoStatusEnum;
  opened_at: string;
  closed_at: string | null;
  disease_code: string | null;
  disease_name: string | null;
  notification_type: string | null;
  requires_immediate_notification: boolean;
  movement_blocked: boolean;
  source_alert_evento_id: string | null;
  closure_reason: string | null;
  observacoes: string | null;
  payload: Record<string, unknown>;

  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

type SanitaryConfirmationV3 = "pending" | "confirmed" | "collision" | "late" | null;

export interface Evento {
  sanitario_v3_confirmation?: SanitaryConfirmationV3;
  id: string;
  fazenda_id: string;
  dominio: DominioEnum;
  occurred_at: string;
  occurred_on?: string;
  animal_id: string | null;
  lote_id: string | null;
  source_task_id: string | null;
  source_tx_id: string | null;
  source_client_op_id: string | null;
  corrige_evento_id: string | null;
  sanitario_caso_id?: string | null;
  observacoes: string | null;
  payload: Record<string, unknown>;
  source_sanitario_agenda_v2_id?: string | null;
  sanitario_sync_v2_nature?:
    | "primary_execution"
    | "correction"
    | "standalone_fact"
    | null;
  sanitario_contract_version?: number | null;
  domain_op_id?: string | null;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventoSanitario {
  sanitario_v3_confirmation?: SanitaryConfirmationV3;
  evento_id: string;
  fazenda_id: string;
  tipo: SanitarioTipoEnum | "avaliacao";
  produto: string | null;
  produto_veterinario_id?: string | null;
  produto_nome_snapshot?: string | null;
  estoque_lote_id?: string | null;
  estoque_lote_codigo_snapshot?: string | null;
  lote_fabricante?: string | null;
  validade_produto?: string | null;
  dose_quantidade?: number | null;
  dose_unidade?: string | null;
  via_aplicacao?: string | null;
  responsavel_nome?: string | null;
  responsavel_tipo?: string | null;
  carencia_carne_dias?: number | null;
  carencia_leite_dias?: number | null;
  carencia_carne_ate?: string | null;
  carencia_leite_ate?: string | null;
  custo_unitario_snapshot?: number | null;
  custo_total_snapshot?: number | null;
  protocol_item_version_id?: string | null;
  protocol_item_logical_key?: string | null;
  protocol_item_version?: number | null;
  protocol_item_snapshot?: Record<string, unknown> | null;
  produto_sanitario_v2_id?: string | null;
  insumo_id?: string | null;
  produto_snapshot?: Record<string, unknown> | null;
  sanitario_contract_version?: number | null;
  domain_op_id?: string | null;
  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventoPesagem {
  evento_id: string;
  fazenda_id: string;
  peso_kg: number;
  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventoEcc {
  event_id: string;
  fazenda_id: string;
  animal_id: string;
  ecc: number;
  escala_min: number;
  escala_max: number;
  escala_passo: number;
  observacoes?: string | null;
  payload: Record<string, unknown>;

  // Sync metadata
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventoNutricao {
  evento_id: string;
  fazenda_id: string;
  alimento_nome: string | null;
  quantidade_kg: number | null;
  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventoMovimentacao {
  evento_id: string;
  fazenda_id: string;
  from_lote_id: string | null;
  to_lote_id: string | null;
  from_pasto_id: string | null;
  to_pasto_id: string | null;
  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventoPastoAvaliacao {
  evento_id: string;
  fazenda_id: string;
  pasto_id: string;
  lote_id: string | null;
  ocupacao_id: string | null;

  momento: PastoAvaliacaoMomentoEnum;
  altura_cm: number | null;
  cobertura_solo: PastoCoberturaSoloEnum | null;
  invasoras_nivel: PastoInvasorasNivelEnum | null;

  ecc_lote_medio: number | null;
  ecc_escala: "1_5";
  fezes_score: PastoFezesScoreEnum | null;

  agua_status: PastoAguaStatusEnum | null;
  suplemento_tipo: string | null;
  suplemento_quantidade: number | null;
  suplemento_unidade: SuplementoUnidadeEnum | null;

  observacoes: string | null;
  payload: Record<string, unknown>;

  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// ---------------------------------------------------------
// REPRODUÇÃO - PAYLOAD V1 CONTRACT
// ---------------------------------------------------------

export interface ReproductionEventPayloadV1 {
  schema_version: 1;

  // Episode Linking
  episode_evento_id?: string; // UUID do evento de serviço (cobertura/IA)
  episode_link_method?: "manual" | "auto_last_open_service" | "unlinked";

  // Common Fields
  observacoes_estruturadas?: Record<string, unknown>;

  // Specific Fields per Type
  // Cobertura
  tecnica_livre?: ReproductionTechniqueEnum;
  reprodutor_tag?: ReproductionBullReferenceEnum;

  // IA
  lote_semen?: string;
  dose_semen_ref?: string;

  // Diagnostico
  resultado?: "positivo" | "negativo" | "inconclusivo";
  metodo_livre?: string;
  data_prevista_parto?: string; // YYYY-MM-DD

  // Parto
  data_parto_real?: string; // YYYY-MM-DD
  numero_crias?: number;
}

export interface EventoReproducao {
  evento_id: string;
  fazenda_id: string;
  tipo: ReproTipoEnum;
  macho_id: string | null;
  payload: ReproductionEventPayloadV1 | Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventoFinanceiro {
  evento_id: string;
  fazenda_id: string;
  tipo: FinanceiroTipoEnum;
  valor_total: number;
  contraparte_id: string | null;
  payload: Record<string, unknown>;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface EventoComercial {
  evento_id: string;
  fazenda_id: string;
  operation_type: CommercialOperationType;
  scope: CommercialOperationScope;
  occurred_at: string;
  quantidade_animais: number;
  peso_vivo_total: number | null;
  peso_medio_derivado: number | null;
  valor_bruto: number | null;
  frete: number | null;
  comissao: number | null;
  descontos: number | null;
  taxas_impostos: number | null;
  valor_liquido_derivado: number | null;
  contraparte_id: string | null;
  contraparte_nome: string | null;
  animal_ids: string[] | null;
  lote_id: string | null;
  finance_transaction_id: string | null;
  titularidade_snapshot?: Record<string, unknown> | null;
  sociedade_snapshot?: Record<string, unknown> | null;
  commercial_signals?: string[] | null;
  valor_por_animal?: Record<string, number> | null;
  snapshot: Record<string, unknown>;
  calculation_status: CommercialOperationCalculationStatus;
  issues: CommercialOperationIssue[];
  limitations: string[];
  observacoes: string | null;

  // Campos de sistema
  client_id: string;
  client_op_id: string;
  client_tx_id: string | null;
  client_recorded_at: string;
  server_received_at?: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface Gesture {
  /** Local-only attribution; synchronization outcomes remain in operation_results. */
  import_lines?: Array<{ import_id: string; entity: "animais" | "lotes" | "pastos"; line: number; identity: string; client_op_id: string }>;
  /** Local command identity only; queue_ops and factual tables retain the payload/receipts. */
  calf_journey_command?: {
    version: 1;
    agenda_id: string;
    animal_id: string;
    event_id: string;
    occurred_at: string;
  };
  diagnostics?: import("./reconciliationTypes").GestureDiagnostics;
  client_tx_id: string;
  fazenda_id: string;
  client_id: string;
  status: GestureStatus;
  sync_result?: GestureSyncResult;
  completed_at?: string;
  last_error?: string;
  retry_count?: number; // P1.3: For exponential backoff retry strategy
  next_attempt_at?: string;
  created_at: string;
  operation_results?: SyncOperationAuditResult[];
}

export interface RejectionReviewEntry {
  action: "reviewed" | "reopened";
  no_pending_action_confirmed?: true;
  actor_id: string;
  at: string;
  reason: string;
}

export interface Rejection {
  /** Anotações locais auditáveis, sem modificar o resultado original. */
  review_history?: RejectionReviewEntry[];
  id?: number;
  client_tx_id: string;
  client_op_id: string;
  fazenda_id: string;
  table: string;
  action: string;
  reason_code: string;
  reason_message: string;
  created_at: string;
  domain_op_id?: string;
  result_status?: Extract<SanitarioSyncV2ResultStatus, "REJECTED" | "CONFLICT">;
  current_revision?: number;
  canonical_status?: string;
  canonical_entity_id?: string;
  payload?: Record<string, unknown>;
}

export interface TelemetryFlushCursor {
  fazenda_id: string;
  created_at: string;
  ids_at_cursor: string[];
  updated_at: string;
}

export interface PilotMetricEvent {
  id: string;
  fazenda_id: string;
  event_name: PilotMetricEventName;
  status: PilotMetricStatus;
  route: string | null;
  entity: string | null;
  quantity: number | null;
  reason_code?: string | null;
  payload: Record<string, unknown>;
  created_at: string;
}

export type PullCursorScope = "global" | "tenant" | "fazenda" | "unscoped";

export interface PullCursor {
  key: string;
  remote_table: string;
  local_store: string;
  scope: PullCursorScope;
  fazenda_id: string | null;
  last_updated_at: string;
  last_id: string | null;
  updated_at: string;
}

// =========================================================
// SYNC API TYPES (sync-batch Edge Function)
// =========================================================

export interface SyncBatchRequest {
  client_id: string;
  fazenda_id: string;
  client_tx_id: string;
  ops: Operation[];
}

export interface SyncBatchResponse {
  server_tx_id: string;
  client_tx_id: string;
  results: SyncOperationResult[];
}

export interface SyncOperationResult {
  op_id: string;
  operation_identity?: {
    fazenda_id: string;
    event_id: string;
    client_op_id: string;
    client_tx_id: string;
  };
  client_op_id?: string;
  domain_op_id?: string;
  status: SanitarioSyncV2ResultStatus | "APPLIED_ALTERED";
  reason_code?: string;
  reason_message?: string;
  retryable?: boolean;
  canonical_entity_id?: string;
  current_revision?: number;
  canonical_status?: string;
  canonical_result?: Record<string, unknown>;
  altered?: { dedup?: "collision_noop" };
}

export interface SyncOperationAuditResult extends SyncOperationResult {
  reproduction_legacy_confirmed?: boolean;
  movement_effective_result?: string;
  movement_effective_decision?: Record<string, unknown>;
  matched: boolean;
  recorded_at: string;
  command?: SanitarioSyncV2Command;
  local_reason_code?: "SYNC_RESULT_OP_NOT_FOUND" | "SYNC_RESULT_ID_MISMATCH" | "SYNC_DEPENDENCY_TERMINAL";
}

// =========================================================
// UTILITY TYPES (para queries com nested selects)
// =========================================================

/**
 * Fazenda com informação do owner (nested select)
 */
export interface FazendaWithOwner extends Fazenda {
  owner?: UserProfile;
}

/**
 * UserFazenda com dados da fazenda (nested select)
 */
export interface UserFazendaWithFarm extends UserFazenda {
  fazendas?: Fazenda;
}

/**
 * Evento com detalhes específicos por domínio (nested select)
 */
export interface EventoWithDetails extends Evento {
  details_sanitario?: EventoSanitario;
  details_pesagem?: EventoPesagem;
  details_nutricao?: EventoNutricao;
  details_movimentacao?: EventoMovimentacao;
  details_pasto_avaliacao?: EventoPastoAvaliacao;
  details_reproducao?: EventoReproducao;
  details_financeiro?: EventoFinanceiro;
  details_comercial?: EventoComercial;
}

// =========================================================
// VALIDATION HELPERS (Payload v1)
// =========================================================

export const ensureSchemaVersion = (payload: unknown): 1 => {
  return 1;
};

export const normalizeDateToISO = (
  dateStr: string | undefined | null,
): string | undefined => {
  if (!dateStr) return undefined;
  // Simple regex check for YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;

  // Try to parse if it's a valid date object or other format
  const d = new Date(dateStr);
  if (!isNaN(d.getTime())) {
    return d.toISOString().split("T")[0];
  }
  return undefined;
};
