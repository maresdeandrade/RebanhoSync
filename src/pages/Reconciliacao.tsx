import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  ChevronDown,
  Download,
  Info,
  MoreHorizontal,
  RefreshCw,
  Trash2,
} from "lucide-react";

import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PageIntro } from "@/components/ui/page-intro";
import { StatusBadge } from "@/components/ui/status-badge";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { useAuth } from "@/hooks/useAuth";
import { retryRejectedOperation } from "@/lib/offline/ops";
import { confirmLegacyPatrimonialWithdrawal } from "@/lib/offline/withdrawalLegacyRecovery";
import { resetOfflineFarmData } from "@/lib/offline/reset";
import {
  exportRejections,
  getRejectionStats,
  listRejections,
  appendRejectionReview,
  purgeRejections,
  removeRejection,
  triggerDownload,
  type RejectionStats,
} from "@/lib/offline/rejections";
import { db } from "@/lib/offline/db";
import { rejectionWasApplied, rejectionReviewedByOperator } from "@/lib/offline/syncPresentation";
import { Textarea } from "@/components/ui/textarea";
import type { Gesture, Operation, Rejection } from "@/lib/offline/types";
import { showError, showSuccess } from "@/utils/toast";

const PAGE_SIZE = 20;
const NON_RETRYABLE_REASON_CODES = new Set([
  "ANTI_TELEPORTE",
  "PERMISSION_DENIED",
  "INVALID_EPISODE_REFERENCE",
  "TAXONOMY_FACTS_SCHEMA_VERSION_REQUIRED",
  "INVALID_TAXONOMY_FACTS_PAYLOAD",
  "VALIDATION_ERROR",
]);

function formatDate(iso: string | undefined): string {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function daysAgo(iso: string | undefined): string {
  if (!iso) return "";
  const diff = Date.now() - new Date(iso).getTime();
  const days = Math.floor(diff / (24 * 60 * 60 * 1000));
  if (days === 0) return "hoje";
  if (days === 1) return "1 dia atras";
  return `${days} dias atras`;
}

function shortId(value?: string | null) {
  return value ? value.slice(0, 8) : "-";
}

function readStringValue(record: unknown, key: string): string | null {
  if (!record || typeof record !== "object" || Array.isArray(record))
    return null;
  const value = (record as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function readNullableId(
  record: unknown,
  key: string,
): string | null | undefined {
  if (!record || typeof record !== "object" || Array.isArray(record))
    return undefined;
  const value = (record as Record<string, unknown>)[key];
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function describeRollback(action: string, operation?: Operation | null, rejection?: Rejection | null) {
  if (operation?.reproduction_projection_event_id) {
    return "A matriz e suas alterações locais foram preservadas; confira o estado remoto antes de reenviar a projeção.";
  }
  if (rejection?.table === "reproduction_v1" && operation?.record.detail?.tipo === "parto") {
    return "Parto, crias e agendas permanecem neste aparelho. O reenvio preserva as identidades registradas.";
  }
  if (rejection?.table === "movement_v1") {
    return "A rejeição e o resultado da movimentação foram preservados. Consulte o histórico e o estado atual antes de uma nova intenção.";
  }
  if (operation?.record.domain === "sanitario_v2" && operation.record.command === "apply_factual_core") {
    return "Fato sanitário preservado neste aparelho. O reenvio explícito mantém a identidade do fato e da baixa de estoque, sem autorizar novos usos.";
  }
  if (action === "INSERT") {
    return "Rollback local aplicado: o registro otimista foi removido deste aparelho.";
  }
  if (action === "DELETE") {
    return "Rollback local aplicado: o registro voltou ao estado visivel neste aparelho.";
  }
  return "Rollback local aplicado: o estado anterior foi restaurado neste aparelho.";
}

function describeRejectionReasonLabel(reasonCode: string) {
  const reason = reasonCode.toUpperCase();

  if (reason.includes("ANTI_TELEPORTE")) return "Movimentacao invalida";
  if (reason.includes("PERMISSION")) return "Permissao";
  if (reason.includes("EPISODE")) return "Vinculo reprodutivo";
  if (reason.includes("TAXONOMY")) return "Categoria derivada";
  if (reason.includes("VALIDATION")) return "Dados invalidos";
  return "Revisao operacional";
}

function describeNextStep(rejection: Rejection) {
  if (rejection.table === "reproduction_v1") return "Verifique o motivo e o estado reprodutivo da matriz antes de reenviar o registro preservado.";
  switch (rejection.reason_code) {
    case "ANTI_TELEPORTE":
      return "Refaca a movimentacao pelo fluxo atual, com origem e destino diferentes.";
    case "PERMISSION_DENIED":
      return "Use um perfil com permissao para esta acao ou encaminhe para owner/manager.";
    case "INVALID_EPISODE_REFERENCE":
      return "Reabra o fluxo reprodutivo e vincule o episodio correto antes de tentar novamente.";
    case "STATE_REVISION_CONFLICT":
      return "O estado remoto mudou. Confira a matriz e suas alterações locais antes de corrigir a divergência.";
    case "REPRODUCTION_PROJECTION_STALE":
      return "Há manejo reprodutivo posterior. Reenvie para conferir o histórico e atualizar a projeção da matriz.";
    case "TAXONOMY_FACTS_SCHEMA_VERSION_REQUIRED":
    case "INVALID_TAXONOMY_FACTS_PAYLOAD":
      return "Ajuste o registro pelo fluxo suportado da UI; nao reenfileire payload manual invalido.";
    case "VALIDATION_ERROR":
      if (rejection.reason_message.toLowerCase().includes("peso")) {
        return "Corrija o peso para ser maior que zero antes de registrar novamente.";
      }
      return "Revise campos obrigatorios e faixas validas antes de reenfileirar.";
    default:
      return "Corrija os dados de origem e so reenfileire quando a regra estiver resolvida.";
  }
}

function describeRetryError(error: unknown) {
  if (!(error instanceof Error)) return "Falha ao rearmar operação rejeitada.";
  switch (error.message) {
    case "REPRODUCTION_PROJECTION_FIELD_CONFLICT": return "A matriz foi alterada nos mesmos campos. Revise o histórico e as alterações antes de continuar.";
    case "REPRODUCTION_PROJECTION_COMMIT_UNKNOWN": return "Não foi possível confirmar se a tentativa anterior foi aplicada. A projeção permanece preservada para revisão.";
    case "REPRODUCTION_PROJECTION_BIRTH_UNVERIFIED": return "Não foi possível confirmar o parto remoto. A projeção permanece preservada neste aparelho.";
    case "REPRODUCTION_PROJECTION_CONTEXT_CHANGED": return "A fazenda ou os dados locais mudaram durante a conferência. Abra novamente a reconciliação.";
    case "REPRODUCTION_PROJECTION_AUTH_REQUIRED": return "Entre novamente na conta para conferir a projeção da matriz.";
    case "REPRODUCTION_PROJECTION_REMOTE_UNAVAILABLE": return "Não foi possível conferir a matriz na fazenda. Verifique a conexão e o cadastro.";
    case "REPRODUCTION_PROJECTION_HISTORY_UNAVAILABLE": return "Não foi possível conferir todo o histórico reprodutivo. Verifique a conexão e tente novamente.";
    case "REPRODUCTION_PROJECTION_HISTORY_INVALID": return "O histórico reprodutivo precisa ser revisado antes de atualizar a projeção.";
    case "REPRODUCTION_PROJECTION_PENDING_HISTORY": return "Sincronize os outros manejos desta matriz antes de atualizar a projeção.";
    default: return error.message;
  }
}

function getCorrectionAction(rejection: Rejection) {
  switch (rejection.reason_code) {
    case "ANTI_TELEPORTE":
      return {
        href: "/registrar?quick=movimentacao",
        label: "Abrir movimentacao",
      };
    case "VALIDATION_ERROR":
      if (rejection.reason_message.toLowerCase().includes("peso")) {
        return {
          href: "/registrar?quick=pesagem",
          label: "Corrigir pesagem",
        };
      }
      return {
        href: "/registrar",
        label: "Reabrir registro",
      };
    case "INVALID_EPISODE_REFERENCE":
    case "TAXONOMY_FACTS_SCHEMA_VERSION_REQUIRED":
    case "INVALID_TAXONOMY_FACTS_PAYLOAD":
      return {
        href: "/registrar",
        label: "Abrir registro",
      };
    default:
      return null;
  }
}

function describeOperation(
  rejection: Rejection,
  op: Operation | null | undefined,
  lotesById: Map<string, string>,
) {
  if (!op) {
    return {
      title: `${rejection.table} ${rejection.action.toLowerCase()}`,
      context: "Operacao original nao encontrada na fila local.",
    };
  }

  if (op.table === "animais") {
    const identificacao =
      readStringValue(op.record, "identificacao") ??
      readStringValue(op.before_snapshot, "identificacao") ??
      `Animal ${shortId(readStringValue(op.record, "id") ?? readStringValue(op.before_snapshot, "id"))}`;
    const beforeLoteId = readNullableId(op.before_snapshot, "lote_id");
    const afterLoteId = readNullableId(op.record, "lote_id");

    if (beforeLoteId !== undefined || afterLoteId !== undefined) {
      const beforeLabel =
        beforeLoteId === null
          ? "Sem lote"
          : (lotesById.get(beforeLoteId ?? "") ??
            `Lote ${shortId(beforeLoteId)}`);
      const afterLabel =
        afterLoteId === null
          ? "Sem lote"
          : (lotesById.get(afterLoteId ?? "") ??
            `Lote ${shortId(afterLoteId)}`);

      return {
        title: identificacao,
        context: `${beforeLabel} -> ${afterLabel}`,
      };
    }

    return {
      title: identificacao,
      context: `Tabela ${op.table} | ${op.action}`,
    };
  }

  if (op.table === "agenda_itens") {
    const tipo =
      readStringValue(op.record, "tipo") ??
      readStringValue(op.before_snapshot, "tipo") ??
      "item de agenda";
    const dominio =
      readStringValue(op.record, "dominio") ??
      readStringValue(op.before_snapshot, "dominio") ??
      "agenda";

    return {
      title: `Agenda ${tipo.replaceAll("_", " ")}`,
      context: dominio,
    };
  }

  if (op.table === "contrapartes") {
    const nome =
      readStringValue(op.record, "nome") ??
      readStringValue(op.before_snapshot, "nome") ??
      `Contraparte ${shortId(readStringValue(op.record, "id"))}`;

    return {
      title: nome,
      context: "Cadastro de parceiro/contraparte",
    };
  }

  if (op.table.startsWith("eventos")) {
    const dominio =
      readStringValue(op.record, "dominio") ??
      readStringValue(op.before_snapshot, "dominio") ??
      op.table.replace("eventos_", "");

    return {
      title: `Evento ${dominio}`,
      context: `Tabela ${op.table} | ${op.action}`,
    };
  }

  return {
    title:
      readStringValue(op.record, "nome") ??
      readStringValue(op.record, "identificacao") ??
      `${op.table} ${op.action.toLowerCase()}`,
    context: `Tabela ${op.table} | ${op.action}`,
  };
}

export default function Reconciliacao() {
  const { activeFarmId, role } = useAuth();
  return <ReconciliacaoFarm key={activeFarmId ?? "no-farm"} activeFarmId={activeFarmId} canManage={role === "owner" || role === "manager"} />;
}

function ReconciliacaoFarm({ activeFarmId, canManage }: { activeFarmId: string | null; canManage: boolean }) {
  // Observe o conteúdo dos gestos e das operações, não apenas o número de rejeições.
  // ACK/retry muda classificação mesmo quando a quantidade preservada é constante.
  const rejectionSnapshot = useLiveQuery(async () => {
    if (!activeFarmId) return "";
    const [rejections, gestures] = await Promise.all([
      db.queue_rejections.where("fazenda_id").equals(activeFarmId).toArray(),
      db.queue_gestures.where("fazenda_id").equals(activeFarmId).toArray(),
    ]);
    const ids = gestures.map((gesture) => gesture.client_tx_id);
    const ops = ids.length ? await db.queue_ops.where("client_tx_id").anyOf(ids).toArray() : [];
    return JSON.stringify([rejections, gestures, ops]);
  }, [activeFarmId]);
  const legacyWithdrawals = useMemo(() => {
    if (typeof rejectionSnapshot !== "string" || !rejectionSnapshot) return [];
    try {
      const [, gestures, operations] = JSON.parse(rejectionSnapshot) as [unknown, Gesture[], Operation[]];
      return gestures.filter(gesture => gesture.last_error === "WITHDRAWAL_LEGACY_REVIEW_REQUIRED").map(gesture => {
        const pending = operations.filter(op => op.client_tx_id === gesture.client_tx_id);
        const link = pending.find(op => op.table === "sociedade_animais");
        return { gesture, linkId: link?.record?.id as string | undefined, animalId: link?.before_snapshot?.animal_id as string | undefined,
          canConfirmPatrimonial: pending.length === 1 && link?.record?.motivo_saida === "retirada_sociedade" };
      });
    } catch { return []; }
  }, [rejectionSnapshot]);
  const requestGeneration = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; requestGeneration.current += 1; }; }, []);
  const lotes = useLiveQuery(
    () =>
      activeFarmId
        ? db.state_lotes.where("fazenda_id").equals(activeFarmId).toArray()
        : [],
    [activeFarmId],
  );

  const [items, setItems] = useState<Rejection[]>([]);
  const [operationsById, setOperationsById] = useState<Map<string, Operation>>(
    () => new Map(),
  );
  const [gesturesByTxId, setGesturesByTxId] = useState<Map<string, Gesture>>(
    () => new Map(),
  );
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [stats, setStats] = useState<RejectionStats>({ count: 0 });
  const [isLoading, setIsLoading] = useState(false);
  const [selectedRejection, setSelectedRejection] = useState<Rejection | null>(
    null,
  );
  const [reviewReason, setReviewReason] = useState("");
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [isReviewing, setIsReviewing] = useState(false);
  const [purgeDialogOpen, setPurgeDialogOpen] = useState(false);
  const [purgeDryRunCount, setPurgeDryRunCount] = useState<number | null>(null);
  const [isPurging, setIsPurging] = useState(false);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [resolvingWithdrawal, setResolvingWithdrawal] = useState<string | null>(null);

  const confirmPatrimonial = async (gesture: Gesture) => {
    if (!activeFarmId || !window.confirm("Confirma que esta retirada era apenas patrimonial e que o animal permaneceu na fazenda?")) return;
    setResolvingWithdrawal(gesture.client_tx_id);
    try {
      await confirmLegacyPatrimonialWithdrawal(activeFarmId, gesture.client_tx_id);
      showSuccess("Retirada patrimonial preparada para sincronização.");
    } catch {
      showError("Não foi possível confirmar o vínculo remoto. O registro continua preservado para revisão.");
    } finally { setResolvingWithdrawal(null); }
  };

  const hydrateOperations = useCallback(
    async (rejections: Rejection[], replace = false, isCurrent: () => boolean = () => true) => {
      const txIds = Array.from(
        new Set(rejections.map((item) => item.client_tx_id)),
      );
      if (txIds.length === 0) {
        if (replace && isCurrent()) {
          setOperationsById(new Map());
          setGesturesByTxId(new Map());
        }
        return;
      }

      const [ops, gestures] = await Promise.all([
        db.queue_ops.where("client_tx_id").anyOf(txIds).toArray(),
        db.queue_gestures.bulkGet(txIds),
      ]);
      if (!isCurrent()) return;
      setOperationsById((current) => {
        const next = replace ? new Map<string, Operation>() : new Map(current);
        for (const op of ops) {
          next.set(op.client_op_id, op);
        }
        return next;
      });
      setGesturesByTxId((current) => {
        const next = replace ? new Map<string, Gesture>() : new Map(current);
        for (const gesture of gestures) {
          if (gesture) next.set(gesture.client_tx_id, gesture);
        }
        return next;
      });
    },
    [],
  );

  const loadFirstPage = useCallback(async () => {
    if (!activeFarmId) return;
    const generation = ++requestGeneration.current;
    const isCurrent = () => mounted.current && requestGeneration.current === generation;
    setIsLoading(true);
    try {
      const [page, summary] = await Promise.all([
        listRejections(activeFarmId, { limit: PAGE_SIZE }),
        getRejectionStats(activeFarmId),
      ]);
      await hydrateOperations(page.items, true, isCurrent);
      if (!isCurrent()) return;
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setStats(summary);
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Falha ao carregar rejeicoes.";
      if (isCurrent()) showError(message);
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  }, [activeFarmId, hydrateOperations]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage, rejectionSnapshot]);

  const loadMore = async () => {
    if (!activeFarmId || !nextCursor) return;
    const generation = requestGeneration.current;
    const isCurrent = () => mounted.current && requestGeneration.current === generation;
    setIsLoading(true);
    try {
      const page = await listRejections(activeFarmId, {
        limit: PAGE_SIZE,
        cursorBefore: nextCursor,
      });
      await hydrateOperations(page.items, false, isCurrent);
      if (!isCurrent()) return;
      setItems((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Falha ao carregar mais itens.";
      if (isCurrent()) showError(message);
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  };

  const lotesById = useMemo(
    () => new Map((lotes ?? []).map((lote) => [lote.id, lote.nome])),
    [lotes],
  );
  const wasApplied = useCallback((rejection: Rejection) =>
    !operationsById.has(rejection.client_op_id) &&
    rejectionWasApplied(rejection, gesturesByTxId.get(rejection.client_tx_id)),
  [gesturesByTxId, operationsById]);
  const wasReviewed = useCallback((rejection: Rejection) => {
    const op = operationsById.get(rejection.client_op_id);
    return wasApplied(rejection) || ((!op || op.sync_state === "REJECTED") && rejectionReviewedByOperator(rejection));
  }, [wasApplied, operationsById]);
  const canRetryRejection = useCallback(
    (
      rejection: Rejection,
      operation?: Operation | null,
      _gesture?: Gesture | null,
    ) =>
      !wasReviewed(rejection) &&
      !NON_RETRYABLE_REASON_CODES.has(rejection.reason_code) &&
      Boolean(operation &&
        (operation.sync_state === "REJECTED" ||
          operation.sync_state === undefined)),
    [wasReviewed],
  );
  const resolvedCount = useMemo(
    () =>
      items.filter((item) =>
        wasReviewed(item),
      ).length,
    [items, wasReviewed],
  );
  const retryableCount = useMemo(
    () =>
      items.filter((item) =>
        canRetryRejection(
          item,
          operationsById.get(item.client_op_id),
          gesturesByTxId.get(item.client_tx_id),
        ),
      ).length,
    [items, operationsById, gesturesByTxId, canRetryRejection],
  );
  const correctionRequiredCount = items.length - retryableCount - resolvedCount;
  const selectedOperation = selectedRejection
    ? (operationsById.get(selectedRejection.client_op_id) ?? null)
    : null;
  const selectedGesture = selectedRejection
    ? (gesturesByTxId.get(selectedRejection.client_tx_id) ?? null)
    : null;
  const selectedResolved = selectedRejection
    ? wasReviewed(selectedRejection)
    : false;
  const selectedPresentation = selectedRejection
    ? describeOperation(selectedRejection, selectedOperation, lotesById)
    : null;
  const selectedRollbackDescription = selectedRejection
    ? describeRollback(selectedRejection.action, selectedOperation, selectedRejection)
    : null;
  const selectedNextStep = selectedRejection
    ? selectedResolved
      ? wasApplied(selectedRejection)
        ? "Operação aplicada em uma sincronização posterior; a rejeição original permanece apenas como histórico. A reconciliação é acompanhada separadamente."
        : "Revisada pelo operador; isso não afirma que a operação foi aplicada. A rejeição permanece no histórico."
      : describeNextStep(selectedRejection)
    : null;
  const selectedCanRetry = selectedRejection
    ? canRetryRejection(selectedRejection, selectedOperation, selectedGesture)
    : false;
  const selectedCorrectionAction = selectedRejection
    ? getCorrectionAction(selectedRejection)
    : null;

  const handleExport = async () => {
    if (!activeFarmId) return;
    try {
      const { blob, filename } = await exportRejections(activeFarmId);
      triggerDownload(blob, filename);
      showSuccess(`Exportado: ${filename}`);
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Falha ao exportar.";
      showError(`Erro ao exportar: ${message}`);
    }
  };

  const handlePurgePreview = async () => {
    if (!activeFarmId) return;
    try {
      const result = await purgeRejections({
        fazendaId: activeFarmId,
        olderThanDays: 7,
        dryRun: true,
      });
      setPurgeDryRunCount(result.deletedCount);
      setPurgeDialogOpen(true);
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Falha ao verificar rejeicoes.";
      showError(`Erro ao verificar: ${message}`);
    }
  };

  const handlePurgeConfirm = async () => {
    if (!activeFarmId) return;
    setIsPurging(true);
    try {
      const result = await purgeRejections({
        fazendaId: activeFarmId,
        olderThanDays: 7,
      });
      showSuccess(`${result.deletedCount} rejeicao(oes) removida(s)`);
      setPurgeDialogOpen(false);
      setPurgeDryRunCount(null);
      await loadFirstPage();
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Falha ao limpar rejeicoes.";
      showError(`Erro ao limpar: ${message}`);
    } finally {
      setIsPurging(false);
    }
  };

  const handleResetOfflineFarm = async () => {
    if (!activeFarmId) return;
    setIsResetting(true);
    try {
      await resetOfflineFarmData(activeFarmId);
      setResetDialogOpen(false);
      setSelectedRejection(null);
      showSuccess("Estado offline da fazenda foi resetado.");
      await loadFirstPage();
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Falha ao resetar estado offline.";
      showError(`Erro ao resetar estado offline: ${message}`);
    } finally {
      setIsResetting(false);
    }
  };

  const handleReview = async () => {
    if (!activeFarmId || selectedRejection?.id == null) return;
    setIsReviewing(true);
    try {
      await appendRejectionReview(activeFarmId, selectedRejection.id,
        rejectionReviewedByOperator(selectedRejection) ? "reopened" : "reviewed", reviewReason, reviewConfirmed);
      setSelectedRejection(null); setReviewReason(""); setReviewConfirmed(false);
      await loadFirstPage();
      showSuccess("Revisão registrada no histórico da rejeição.");
    } catch (error) {
      showError(error instanceof Error ? error.message : "Não foi possível registrar a revisão.");
    } finally { setIsReviewing(false); }
  };

  const handleRetry = async (rejection: Rejection) => {
    const operation = operationsById.get(rejection.client_op_id);
    if (!canRetryRejection(rejection, operation)) {
      showError(describeNextStep(rejection));
      return;
    }

    try {
      await retryRejectedOperation(rejection);
    } catch (error) {
      showError(describeRetryError(error));
      return;
    }
    showSuccess(
      "Mesma operação rearmada com identidade preservada. Sincronização pendente.",
    );
    await loadFirstPage();
  };

  const handleClear = async (rejection: Rejection) => {
    if (!activeFarmId || rejection.id == null) return;
    try {
      if (!await removeRejection(activeFarmId, rejection.id)) {
        showError("Não foi possível remover. Verifique se a operação ainda está na fila.");
        return;
      }
    } catch {
      showError("Não foi possível remover a rejeição.");
      return;
    }
    showSuccess("Rejeicao removida.");
    await loadFirstPage();
  };

  return (
    <div className="space-y-5">
      <PageIntro
        variant="plain"
        eyebrow="Suporte operacional"
        title="Reconciliacao offline"
        meta={
          <>
            <StatusBadge tone={stats.count > 0 ? "danger" : "success"}>
              {stats.count} rejeicao(oes)
            </StatusBadge>
            {stats.oldestAt ? (
              <StatusBadge tone="warning">
                Mais antiga {daysAgo(stats.oldestAt)}
              </StatusBadge>
            ) : null}
            {correctionRequiredCount > 0 ? (
              <StatusBadge tone="warning">
                {correctionRequiredCount} corrigir no fluxo
              </StatusBadge>
            ) : null}
            {resolvedCount > 0 ? (
              <StatusBadge tone="success">
                {resolvedCount} sem revisão pendente
              </StatusBadge>
            ) : null}
            {retryableCount > 0 ? (
              <StatusBadge tone="info">{retryableCount} para reenviar</StatusBadge>
            ) : null}
          </>
        }
        actions={
          <>
            {stats.count > 0 ? (
              <Button variant="outline" onClick={handleExport}>
                <Download className="mr-2 h-4 w-4" />
                Exportar
              </Button>
            ) : null}
            {stats.count > 0 ? (
              <Button variant="outline" onClick={handlePurgePreview}>
                <Trash2 className="mr-2 h-4 w-4" />
                Limpar antigas
              </Button>
            ) : null}
          </>
        }
      />
      {legacyWithdrawals.length > 0 ? (
        <Card><CardContent className="space-y-2 p-4">
          <p className="font-semibold">Retiradas antigas aguardam revisão</p>
          <p>Os registros foram preservados neste aparelho. A intenção de saída física não pôde ser confirmada; confira o vínculo e o histórico antes de corrigir o registro.</p>
          {legacyWithdrawals.map(({ gesture, linkId, animalId, canConfirmPatrimonial }) => <div key={gesture.client_tx_id} className="flex flex-wrap items-center gap-2">
            <span>Registro {shortId(gesture.client_tx_id)} · vínculo {shortId(linkId)} · animal {shortId(animalId)} · {formatDate(gesture.created_at)}</span>
            {canConfirmPatrimonial && canManage ? <Button variant="outline" disabled={resolvingWithdrawal !== null} onClick={() => void confirmPatrimonial(gesture)}>Confirmar retirada apenas patrimonial</Button> : <span>Revisão por responsável necessária.</span>}
          </div>)}
        </CardContent></Card>
      ) : null}

      <Toolbar>
        <ToolbarGroup className="flex-1 gap-2">
          <StatusBadge tone="info">
            {items.length} item(ns) carregado(s)
          </StatusBadge>
        </ToolbarGroup>
        <ToolbarGroup className="gap-2">
          {correctionRequiredCount > 0 ? (
            <StatusBadge tone="warning">
              {correctionRequiredCount} exigem correcao manual
            </StatusBadge>
          ) : null}
          {retryableCount > 0 ? (
            <StatusBadge tone="info">
              {retryableCount} podem voltar para a fila
            </StatusBadge>
          ) : null}
          {resolvedCount > 0 ? (
            <StatusBadge tone="success">
              {resolvedCount} sem revisão pendente
            </StatusBadge>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <Trash2 className="mr-2 h-4 w-4" />
                Acoes avancadas
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setResetDialogOpen(true)}>
                <Trash2 className="mr-2 h-4 w-4" />
                Resetar offline
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ToolbarGroup>
      </Toolbar>

      {items.length === 0 && !isLoading ? (
        <EmptyState icon={AlertCircle} title="Fila limpa" />
      ) : (
        <div className="space-y-3">
          {items.map((rejection) => {
            const operation =
              operationsById.get(rejection.client_op_id) ?? null;
            const resolved = wasReviewed(rejection);
            const presentation = describeOperation(
              rejection,
              operation,
              lotesById,
            );
            const nextStep = resolved
              ? wasApplied(rejection)
                ? "Operação aplicada em uma sincronização posterior; a rejeição original permanece apenas como histórico. A reconciliação é acompanhada separadamente."
                : "Revisada pelo operador; isso não afirma que a operação foi aplicada. A rejeição permanece no histórico."
              : describeNextStep(rejection);
            const canRetry = canRetryRejection(
              rejection,
              operation,
              gesturesByTxId.get(rejection.client_tx_id),
            );
            const correctionAction = getCorrectionAction(rejection);

            return (
              <Card key={rejection.id} className="shadow-none">
                <CardContent className="space-y-4 p-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <button
                      type="button"
                      className="min-w-0 flex-1 space-y-3 text-left"
                      onClick={() => setSelectedRejection(rejection)}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone="danger">
                          {describeRejectionReasonLabel(rejection.reason_code)}
                        </StatusBadge>
                        {rejection.table !== "movement_v1" ? (
                          <StatusBadge tone="warning">Rollback aplicado</StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral">Resultado preservado</StatusBadge>
                        )}
                        <StatusBadge
                          tone={
                            resolved ? "success" : canRetry ? "info" : "warning"
                          }
                        >
                          {resolved
                            ? wasApplied(rejection) ? "Aplicada após reenvio" : "Revisada pelo operador"
                            : canRetry
                              ? "Pode reenfileirar"
                              : "Corrigir no fluxo"}
                        </StatusBadge>
                        <StatusBadge tone="neutral">
                          {rejection.action}
                        </StatusBadge>
                      </div>
                      <div className="space-y-1">
                        <p className="font-medium text-foreground">
                          {presentation.title}
                        </p>
                      </div>
                      <p className="hidden text-xs text-muted-foreground">
                        {formatDate(rejection.created_at)} ·{" "}
                        {daysAgo(rejection.created_at)}
                      </p>
                    </button>

                    <div className="flex shrink-0 items-center gap-2 lg:flex-col lg:items-end">
                      <p className="text-xs text-muted-foreground">
                        {formatDate(rejection.created_at)}
                      </p>
                      <StatusBadge tone="neutral">
                        {daysAgo(rejection.created_at)}
                      </StatusBadge>
                    </div>
                  </div>

                  <div className="grid gap-3 lg:grid-cols-2">
                    <div className="rounded-xl border border-border/70 bg-muted/20 p-4">
                      <p className="text-xs uppercase text-muted-foreground">
                        {resolved ? "Rejeição original" : "Servidor rejeitou"}
                      </p>
                      <p className="mt-2 text-sm leading-6 text-foreground">
                        {rejection.reason_message}
                      </p>
                    </div>

                    <div className="rounded-xl border border-border/70 bg-muted/20 p-4">
                      <p className="text-xs uppercase text-muted-foreground">
                        {resolved ? "Status atual" : "Proximo passo seguro"}
                      </p>
                      <p className="mt-2 text-sm leading-6 text-foreground">
                        {nextStep}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-3 border-t border-border/70 pt-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setSelectedRejection(rejection)}
                      >
                        <Info className="mr-2 h-4 w-4" />
                        Ver detalhes
                      </Button>

                      {canRetry ? (
                        <Button
                          size="sm"
                          onClick={() => handleRetry(rejection)}
                        >
                          <RefreshCw className="mr-2 h-4 w-4" />
                          Re-enfileirar
                        </Button>
                      ) : !resolved && correctionAction ? (
                        <Button asChild size="sm">
                          <Link to={correctionAction.href}>
                            {correctionAction.label}
                          </Link>
                        </Button>
                      ) : !resolved ? (
                        <Button size="sm" disabled>
                          Corrigir fora desta tela
                        </Button>
                      ) : null}

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="outline"
                            size="icon"
                            aria-label="Acoes da rejeicao"
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onClick={() => setSelectedRejection(rejection)}
                          >
                            <Info className="mr-2 h-4 w-4" />
                            Ver detalhes
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onClick={() => handleClear(rejection)}
                          >
                            <Trash2 className="mr-2 h-4 w-4" />
                            Remover
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}

          {nextCursor ? (
            <Button
              variant="outline"
              className="w-full"
              onClick={loadMore}
              disabled={isLoading}
            >
              <ChevronDown className="mr-2 h-4 w-4" />
              {isLoading ? "Carregando..." : "Carregar mais"}
            </Button>
          ) : null}
        </div>
      )}

      <Dialog
        open={!!selectedRejection}
        onOpenChange={(open) => { if (!open) { setSelectedRejection(null); setReviewReason(""); setReviewConfirmed(false); } }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Detalhe da rejeicao</DialogTitle>
            <DialogDescription className="sr-only">
              Dados de revisao do registro rejeitado.
            </DialogDescription>
          </DialogHeader>

          {selectedRejection && selectedPresentation ? (
            <div className="space-y-4 rounded-xl border border-border/70 bg-background/80 p-4 text-sm">
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <p className="text-xs uppercase text-muted-foreground">
                    Motivo
                  </p>
                  <StatusBadge tone="danger">
                    {describeRejectionReasonLabel(
                      selectedRejection.reason_code,
                    )}
                  </StatusBadge>
                </div>
                <div className="space-y-1">
                  <p className="text-xs uppercase text-muted-foreground">
                    Data
                  </p>
                  <p className="text-foreground">
                    {formatDate(selectedRejection.created_at)}
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs uppercase text-muted-foreground">
                    Registro afetado
                  </p>
                  <p className="text-foreground">
                    {selectedPresentation.title}
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs uppercase text-muted-foreground">
                    Acao
                  </p>
                  <StatusBadge tone="neutral">
                    {selectedRejection.action}
                  </StatusBadge>
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-xs uppercase text-muted-foreground">
                  Contexto
                </p>
                <p className="leading-6 text-muted-foreground">
                  {selectedPresentation.context}
                </p>
              </div>

              <div className="space-y-1">
                <p className="text-xs uppercase text-muted-foreground">
                  Mensagem do servidor
                </p>
                <p className="leading-6 text-muted-foreground">
                  {selectedRejection.reason_message}
                </p>
              </div>

              <div className="space-y-1">
                <p className="text-xs uppercase text-muted-foreground">
                  Rollback local
                </p>
                <p className="leading-6 text-muted-foreground">
                  {selectedRollbackDescription}
                </p>
              </div>

              <div className="space-y-1">
                <p className="text-xs uppercase text-muted-foreground">
                  {selectedResolved ? "Status atual" : "Proximo passo seguro"}
                </p>
                <p className="leading-6 text-muted-foreground">
                  {selectedNextStep}
                </p>
              </div>

              <div className="grid gap-3">
                <div className="space-y-1">
                  <p className="text-xs uppercase text-muted-foreground">
                    TX ID
                  </p>
                  <p className="break-all font-mono text-xs text-foreground">
                    {selectedRejection.client_tx_id}
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs uppercase text-muted-foreground">
                    OP ID
                  </p>
                  <p className="break-all font-mono text-xs text-foreground">
                    {selectedRejection.client_op_id}
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {selectedRejection && !wasApplied(selectedRejection) ? (
            <div className="space-y-2 rounded-lg border p-3 text-sm">
              <p>A revisão é uma declaração do operador e não confirma aplicação nem remove pendências.</p>
              {selectedRejection.review_history?.map((entry, index) => (
                <p key={`${entry.at}-${index}`} className="text-muted-foreground">
                  {entry.action === "reviewed" ? "Revisada" : "Reaberta"} · {formatDate(entry.at)} · {entry.actor_id}: {entry.reason}
                </p>
              ))}
              <label className="block" htmlFor="review-reason">Justificativa da revisão</label>
              <Textarea id="review-reason" value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} />
              {!rejectionReviewedByOperator(selectedRejection) ? (
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={reviewConfirmed} onChange={(event) => setReviewConfirmed(event.target.checked)} />
                  Confirmo que não há ação operacional pendente para esta rejeição.
                </label>
              ) : null}
              <Button type="button" variant="outline" disabled={isReviewing || !reviewReason.trim() || (!rejectionReviewedByOperator(selectedRejection) && !reviewConfirmed)} onClick={() => void handleReview()}>
                {rejectionReviewedByOperator(selectedRejection) ? "Reabrir revisão" : "Marcar como revisada"}
              </Button>
            </div>
          ) : null}
          <DialogFooter>
            {selectedCanRetry ? (
              <Button
                variant="outline"
                onClick={() => {
                  if (selectedRejection) {
                    void handleRetry(selectedRejection);
                  }
                  setSelectedRejection(null);
                }}
              >
                <RefreshCw className="mr-2 h-4 w-4" />
                Re-enfileirar
              </Button>
            ) : !selectedResolved && selectedCorrectionAction ? (
              <Button asChild variant="outline">
                <Link
                  to={selectedCorrectionAction.href}
                  onClick={() => setSelectedRejection(null)}
                >
                  {selectedCorrectionAction.label}
                </Link>
              </Button>
            ) : !selectedResolved ? (
              <Button variant="outline" disabled>
                Corrigir fora desta tela
              </Button>
            ) : null}
            <Button
              variant="destructive"
              onClick={() => {
                if (selectedRejection) {
                  void handleClear(selectedRejection);
                }
                setSelectedRejection(null);
              }}
            >
              <Trash2 className="mr-2 h-4 w-4" />
              Remover
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={purgeDialogOpen} onOpenChange={setPurgeDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Limpar rejeicoes antigas</DialogTitle>
            <DialogDescription>
              Remove registros locais com mais de 7 dias.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-xl border border-border/70 bg-muted/20 p-4 text-center">
            <p className="text-3xl font-semibold text-foreground">
              {purgeDryRunCount ?? 0}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              rejeicao(oes) serao removida(s)
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setPurgeDialogOpen(false);
                setPurgeDryRunCount(null);
              }}
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={handlePurgeConfirm}
              disabled={isPurging || purgeDryRunCount === 0}
            >
              {isPurging ? "Removendo..." : "Confirmar limpeza"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Resetar estado offline</DialogTitle>
            <DialogDescription>
              Remove dados locais desta fazenda neste navegador.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetDialogOpen(false)}>
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={handleResetOfflineFarm}
              disabled={isResetting}
            >
              {isResetting ? "Resetando..." : "Confirmar reset"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
