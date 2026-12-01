import { useLiveQuery } from "dexie-react-hooks";
import { Map as MapIcon, Plus, Upload } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import { EmptyState } from "@/components/EmptyState";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageIntro } from "@/components/ui/page-intro";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { db } from "@/lib/offline/db";
import { useAuth } from "@/hooks/useAuth";
import type { Pasto } from "@/lib/offline/types";

function getPastoDisplayLabels(pasto: Pasto) {
  const tipoArea = pasto.tipo_area || pasto.tipo_pasto || "Nao informado";
  const forrageira =
    pasto.forrageira_cultivar ||
    pasto.forrageira_nome ||
    pasto.forrageira_genero ||
    tipoArea;

  return { tipoArea, forrageira };
}

function formatDateLabel(value: string | null | undefined) {
  if (!value) return "-";
  return new Date(value).toLocaleDateString("pt-BR");
}

function PastoCard({ pasto }: { pasto: Pasto }) {
  const lotesNoPasto = useLiveQuery(
    () => db.state_lotes.where("pasto_id").equals(pasto.id).filter((lote) => lote.fazenda_id === pasto.fazenda_id && !lote.deleted_at).toArray(),
    [pasto.id],
  );
  const ultimaRonda = useLiveQuery(async () => {
    const detalhes = await db.event_eventos_pasto_avaliacao
      .where("pasto_id")
      .equals(pasto.id)
      .filter((avaliacao) => !avaliacao.deleted_at)
      .toArray();

    if (detalhes.length === 0) return null;

    const eventos = await db.event_eventos
      .bulkGet(detalhes.map((avaliacao) => avaliacao.evento_id));
    const eventosById = new Map(
      eventos.filter((evento) => evento && evento.fazenda_id === pasto.fazenda_id && !evento.deleted_at).map((evento) => [evento!.id, evento!]),
    );

    return detalhes
      .map((avaliacao) => ({
        avaliacao,
        evento: eventosById.get(avaliacao.evento_id) ?? null,
      }))
      .filter(({ evento }) => evento !== null)
      .sort((a, b) => {
        const aDate = a.evento?.occurred_at ?? a.avaliacao.created_at;
        const bDate = b.evento?.occurred_at ?? b.avaliacao.created_at;
        return bDate.localeCompare(aDate);
      })[0];
  }, [pasto.id]);
  const animaisNoPasto = useLiveQuery(async () => {
    const lotes = await db.state_lotes
      .where("pasto_id")
      .equals(pasto.id)
      .filter((lote) => lote.fazenda_id === pasto.fazenda_id && !lote.deleted_at)
      .toArray();
    if (lotes.length === 0) return 0;

    let total = 0;
    for (const lote of lotes) {
      total += await db.state_animais.where("lote_id").equals(lote.id).filter((animal) => animal.fazenda_id === pasto.fazenda_id && !animal.deleted_at && animal.status === "ativo").count();
    }
    return total;
  }, [pasto.id]);
  const labels = getPastoDisplayLabels(pasto);
  const loteAtual = lotesNoPasto === undefined ? "Carregando" : lotesNoPasto[0]?.nome ?? "Vazio";
  const ultimaRondaData = formatDateLabel(
    ultimaRonda?.evento?.occurred_at ?? ultimaRonda?.avaliacao?.created_at,
  );

  return (
    <Link
      to={`/pastos/${pasto.id}`}
      className="flex min-h-[220px] flex-col gap-4 rounded-xl border border-border/70 bg-card p-4 shadow-none transition-colors hover:border-primary/40"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-base font-semibold text-foreground">
            {pasto.nome}
          </p>
          <p className="truncate text-sm text-muted-foreground">
            {labels.forrageira} · {pasto.area_ha == null ? "Área não informada" : `${pasto.area_ha} ha`}
          </p>
        </div>
        <StatusBadge tone="neutral">
          {animaisNoPasto === undefined ? "Carregando" : `${animaisNoPasto} animais`}
        </StatusBadge>
      </div>

      <p className="text-sm text-muted-foreground">
        {pasto.capacidade_ua == null ? "Capacidade não informada" : `Capacidade estimada: ${pasto.capacidade_ua} UA`}
      </p>

      <div className="mt-auto grid grid-cols-2 gap-4 border-t border-border/70 pt-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase text-muted-foreground">
            Lote atual
          </p>
          <p className="mt-1 truncate font-semibold text-foreground">{loteAtual}</p>
        </div>
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase text-muted-foreground">
            Ultima ronda
          </p>
          <p className="mt-1 truncate font-semibold text-foreground">
            {ultimaRondaData}
          </p>
        </div>
      </div>
    </Link>
  );
}

const PastosContent = () => {
  const navigate = useNavigate();
  const { activeFarmId } = useAuth();
  const pastos = useLiveQuery(async () => {
    if (!activeFarmId) return [];
    return db.state_pastos
      .where("fazenda_id")
      .equals(activeFarmId)
      .filter((pasto) => !pasto.deleted_at)
      .toArray();
  }, [activeFarmId]);

  const capacidadeTotal = (pastos ?? []).reduce(
    (total, pasto) => total + (pasto.capacidade_ua ?? 0),
    0,
  );
  const areaTotal = (pastos ?? []).reduce(
    (total, pasto) => total + (pasto.area_ha ?? 0),
    0,
  );
  const animaisNoCampo = useLiveQuery(async () => {
    if (!pastos?.length) return 0;

    let total = 0;
    for (const pasto of pastos) {
      const lotes = await db.state_lotes
        .where("pasto_id")
        .equals(pasto.id)
        .toArray();
      for (const lote of lotes) {
        total += await db.state_animais
          .where("lote_id")
          .equals(lote.id)
          .count();
      }
    }

    return total;
  }, [pastos]);

  return (
    <PageContainer width="standard" className="space-y-5">
      <PageIntro
        variant="plain"
        title="Pastos"
        description="Estado atual de ocupacao e ultima ronda executada. Movimentacoes historicas ficam rastreadas no detalhe do pasto."
        meta={
          <>
            {activeFarmId && pastos ? (
              <>
                <StatusBadge tone="neutral">{pastos.length} pastos</StatusBadge>
                <StatusBadge tone="neutral">
                  {pastos.some((pasto) => pasto.area_ha == null)
                    ? pastos.every((pasto) => pasto.area_ha == null)
                      ? "Área indisponível"
                      : `${areaTotal.toFixed(1)} ha · cobertura parcial`
                    : `${areaTotal.toFixed(1)} ha`}
                </StatusBadge>
              </>
            ) : null}
          </>
        }
        actions={
          <>
            <Link to="/pastos/importar">
              <Button variant="outline">
                <Upload className="mr-2 h-4 w-4" />
                Importar planilha
              </Button>
            </Link>
            <Button onClick={() => navigate("/pastos/novo")}>
              <Plus className="mr-2 h-4 w-4" />
              Novo pasto
            </Button>
          </>
        }
      />

      {!activeFarmId ? (
        <p className="text-sm text-muted-foreground">Selecione uma fazenda para consultar os pastos.</p>
      ) : pastos === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">Carregando pastos...</p>
      ) : pastos.length === 0 ? (
        <EmptyState
          icon={MapIcon}
          title="Nenhum pasto cadastrado"
          description="Cadastre pastos para acompanhar ocupacao atual; rondas e movimentacoes aparecerao como historico executado."
          action={{
            label: "Cadastrar primeiro pasto",
            onClick: () => navigate("/pastos/novo"),
          }}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {pastos.map((pasto) => (
            <PastoCard key={pasto.id} pasto={pasto} />
          ))}
        </div>
      )}
    </PageContainer>
  );
};

export default function Pastos() {
  const { activeFarmId } = useAuth();
  return <PastosContent key={activeFarmId ?? ""} />;
}
