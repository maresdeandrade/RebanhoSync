import { useLiveQuery } from "dexie-react-hooks";
import { useMemo } from "react";
import { Beef, Layers, Plus, Upload } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import { EmptyState } from "@/components/ui/empty-state";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/ui/page-header";
import { SectionHeader } from "@/components/ui/section-header";
import { MetricCard } from "@/components/ui/metric-card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/offline/db";
import { useLotes } from "@/hooks/useLotes";
import type { Lote } from "@/lib/offline/types";
import { useAuth } from "@/hooks/useAuth";
import { useOccupancyData } from "@/features/occupancy/useOccupancyData";
import { presentObservedOccupancyPerformance } from "@/features/occupancy/observedOccupancyPerformanceAdapter";
import type { OccupancyPerformanceAggregate } from "@/lib/occupancy/occupancyPerformance";

function LoteCard({ lote, performance }: { lote: Lote; performance?: OccupancyPerformanceAggregate }) {
  const pasto = useLiveQuery(
    () => (lote.pasto_id ? db.state_pastos.get(lote.pasto_id) : null),
    [lote.pasto_id],
  );
  const touro = useLiveQuery(
    () => (lote.touro_id ? db.state_animais.get(lote.touro_id) : null),
    [lote.touro_id],
  );
  const totalAnimais = useLiveQuery(
    () => db.state_animais.where("lote_id").equals(lote.id).count(),
    [lote.id],
  );
  const tipoLote =
    typeof lote.payload?.tipo === "string" && lote.payload.tipo.trim()
      ? lote.payload.tipo
      : "Agrupamento";
  const observedWeight = presentObservedOccupancyPerformance(performance);

  return (
    <Link
      to={`/lotes/${lote.id}`}
      className="flex min-h-[150px] flex-col gap-4 rounded-xl border border-border/70 bg-card p-4 shadow-none transition-colors hover:border-primary/40"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-base font-semibold text-foreground">{lote.nome}</p>
          <p className="truncate text-sm text-muted-foreground">{tipoLote}</p>
        </div>
        {lote.status !== "ativo" ? (
          <StatusBadge tone="neutral">Inativo</StatusBadge>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-4 border-t border-border/70 pt-3 text-sm sm:grid-cols-3">
        <div>
          <p className="text-xs font-semibold uppercase text-muted-foreground">
            Animais
          </p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
            {typeof totalAnimais === "number" ? totalAnimais : "-"}
          </p>
        </div>
        <div className="min-w-0 sm:col-auto">
          <p className="text-xs font-semibold uppercase text-muted-foreground">
            Peso final observado
          </p>
          <p className="mt-1 text-base font-semibold tabular-nums text-foreground">
            {observedWeight.finalWeightKg == null ? (observedWeight.status.status === "bloqueado" ? "Conflito factual" : "Dados indisponíveis") : `${observedWeight.finalWeightKg.toFixed(1)} kg`}
          </p>
          {observedWeight.finalWeightKg != null ? <p className="text-xs text-muted-foreground">Cobertura parcial</p> : null}
        </div>
        <div className="col-span-2 min-w-0 sm:col-span-1">
          <p className="text-xs font-semibold uppercase text-muted-foreground">
            Pasto
          </p>
          <p className="mt-1 text-base font-semibold leading-6 text-foreground sm:truncate sm:text-lg">
            {pasto?.nome ?? "-"}
          </p>
        </div>
      </div>

      {touro ? (
        <div className="mt-auto flex items-center gap-2 text-xs text-muted-foreground">
          <Beef className="h-4 w-4" />
          <span className="truncate">Reprodutor {touro.identificacao}</span>
        </div>
      ) : null}
    </Link>
  );
}

const Lotes = () => {
  const navigate = useNavigate();
  const lotes = useLotes();
  const { activeFarmId } = useAuth();
  const initialReferenceDate = useMemo(() => new Date().toISOString(), []);
  const factualReferenceDate = useLiveQuery(async () => {
    if (!activeFarmId) return null;
    await Promise.all([
      db.event_eventos.where("fazenda_id").equals(activeFarmId).count(),
      db.event_eventos_pesagem.where("fazenda_id").equals(activeFarmId).count(),
      db.event_eventos_movimentacao.where("fazenda_id").equals(activeFarmId).count(),
    ]);
    return new Date().toISOString();
  }, [activeFarmId]);
  const referenceDate = factualReferenceDate ?? initialReferenceDate;
  const { observedLotPerformanceById } = useOccupancyData(activeFarmId ?? "", referenceDate);

  const lotesKey = lotes ? JSON.stringify([activeFarmId, ...lotes.map((lote) => lote.id).sort()]) : null;
  const totalAnimaisSnapshot = useLiveQuery(async () => {
    if (!lotes || !lotesKey) return null;

    let total = 0;
    for (const lote of lotes) {
      total += await db.state_animais.where("lote_id").equals(lote.id).count();
    }
    return { key: lotesKey, total };
  }, [lotes, lotesKey]);
  const totalAnimais = totalAnimaisSnapshot && totalAnimaisSnapshot.key === lotesKey ? totalAnimaisSnapshot.total : undefined;

  const ativos = lotes?.filter((lote) => lote.status === "ativo").length ?? 0;
  const comPasto = lotes?.filter((lote) => Boolean(lote.pasto_id)).length ?? 0;

  return (
    <PageContainer width="standard" className="space-y-6">
      <PageHeader
        variant="plain"
        title="Lotes"
        description="Estado atual dos agrupamentos do rebanho. Movimentacoes e manejos executados ficam no historico do lote."
        meta={
          <>
            {activeFarmId && lotes ? (
              <>
                <StatusBadge tone="neutral">{lotes.length} lotes</StatusBadge>
                <StatusBadge tone="success">{ativos} ativos</StatusBadge>
              </>
            ) : null}
          </>
        }
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/lotes/importar">
                <Upload className="mr-2 h-4 w-4" />
                Importar planilha
              </Link>
            </Button>
            <Button onClick={() => navigate("/lotes/novo")}>
              <Plus className="mr-2 h-4 w-4" />
              Novo lote
            </Button>
          </>
        }
      />

      {activeFarmId && lotes && lotes.length > 0 ? (
        <section aria-label="Resumo dos lotes" className="grid gap-3 sm:grid-cols-3">
          <MetricCard
            label="Lotes ativos"
            value={ativos}
            hint={`De ${lotes.length} cadastrados`}
            tone="success"
            icon={<Layers className="h-4 w-4" />}
          />
          <MetricCard
            label="Animais alocados"
            value={typeof totalAnimais === "number" ? totalAnimais : "-"}
            hint="Distribuidos nos lotes"
            tone="default"
            icon={<Beef className="h-4 w-4" />}
          />
          <MetricCard
            label="Em pastejo"
            value={comPasto}
            hint={`De ${lotes.length} lotes com pasto`}
            tone="info"
            icon={<Layers className="h-4 w-4" />}
          />
        </section>
      ) : null}

      {!activeFarmId ? (
        <p className="text-sm text-muted-foreground">Selecione uma fazenda para consultar os lotes.</p>
      ) : lotes === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">Carregando lotes...</p>
      ) : lotes.length === 0 ? (
        <EmptyState
          icon={Layers}
          title="Nenhum lote cadastrado"
          description="Cadastre lotes para acompanhar o estado atual; o historico aparece depois que houver eventos executados."
          action={{
            label: "Criar primeiro lote",
            onClick: () => navigate("/lotes/novo"),
          }}
        />
      ) : (
        <section aria-label="Agrupamentos de animais" className="space-y-3">
          <SectionHeader
            level={2}
            title="Agrupamentos de animais"
            description="Visao dos lotes com peso observado, pasto alocado e reprodutores vinculados"
          />
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {lotes.map((lote) => (
              <LoteCard key={lote.id} lote={lote} performance={lote.fazenda_id === activeFarmId && observedLotPerformanceById.get(lote.id)?.fazendaId === activeFarmId ? observedLotPerformanceById.get(lote.id) : undefined} />
            ))}
          </div>
        </section>
      )}
    </PageContainer>
  );
};

export default Lotes;
