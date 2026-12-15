import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  ChevronLeft,
  ClipboardCheck,
  Dna,
  HeartPulse,
  History,
  Scale,
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  CalfInitialEditor,
  type CalfInitialDraft,
} from "@/components/animals/CalfInitialEditor";
import { AnimalKinshipBadges } from "@/components/animals/AnimalKinshipBadges";
import { AnimalWeightVariationBadge } from "@/components/animals/AnimalWeightVariationBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CalfSanitaryAgenda } from "@/components/animals/CalfSanitaryAgenda";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageIntro } from "@/components/ui/page-intro";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAuth } from "@/hooks/useAuth";
import { useAnimalWeightPresentation } from "@/hooks/useAnimalWeightPresentation";
import { deriveAnimalTaxonomy } from "@/lib/animals/taxonomy";
import {
  formatWeight,
  formatWeightInput,
  formatWeightPerDay,
  formatWeightValue,
  getWeightInputStep,
  getWeightUnitLabel,
  parseWeightInput,
} from "@/lib/format/weight";
import { db } from "@/lib/offline/db";
import type { Animal, AgendaItem } from "@/lib/offline/types";
import {
  getCalfJourneyMilestoneKey,
  getCalfJourneyStage,
  isCalfJourneyAgendaItem,
} from "@/lib/reproduction/calfJourney";
import {
  getBirthEventId,
  getNeonatalSetup,
  hasPendingNeonatalSetup,
  wasGeneratedFromBirthEvent,
} from "@/lib/reproduction/neonatal";
import { registerPostPartumGesture } from "@/lib/reproduction/registerPostPartum";
import { registerCalfFollowupWeight, registerCalfJourneyGesture } from "@/lib/reproduction/registerCalfJourney";
import { showError, showSuccess } from "@/utils/toast";
import {
  buildAnimalWeightHistory,
  buildAnimalWeightSummary,
} from "@/lib/insights/animalWeightPresentation";

type TimelineItem = {
  id: string;
  occurredAt: string;
  title: string;
  detail: string;
  tone: string;
};

type JourneyActionDraft = {
  pesoKg: string;
  loteId: string;
  occurrenceDate: string;
};

const KEEP_CURRENT_LOTE = "__manter_lote__";

function formatDate(value: string | null | undefined) {
  if (!value) return "Sem data";
  const civilDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (civilDate) return `${civilDate[3]}/${civilDate[2]}/${civilDate[1]}`;
  return new Date(value).toLocaleDateString("pt-BR");
}

function getInitialDraft(
  calf: Animal,
  fallbackLoteId: string | null,
  weightUnit: "kg" | "arroba",
): CalfInitialDraft {
  const neonatalSetup = getNeonatalSetup(calf.payload);
  return {
    calfId: calf.id,
    identificacao: calf.identificacao,
    nome: calf.nome ?? "",
    loteId: calf.lote_id ?? fallbackLoteId,
    pesoKg:
      typeof neonatalSetup?.initial_weight_kg === "number"
        ? formatWeightInput(neonatalSetup.initial_weight_kg, weightUnit)
        : "",
    curaUmbigo: Boolean(neonatalSetup?.umbigo_curado_at),
  };
}

function journeyStatusLabel(status: AgendaItem["status"]) {
  switch (status) {
    case "concluido": return "Concluido";
    case "agendado": return "Agendado";
    case "cancelado": return "Cancelado";
    default: return status;
  }
}

function journeyItemLabel(item: AgendaItem) {
  return (typeof item.payload?.milestone_label === "string" ? item.payload.milestone_label : item.tipo) || "Marco da cria";
}

function showJourneyWeight(milestoneKey: string | null, status: AgendaItem["status"]) {
  return (milestoneKey === "pesagem_d7" || milestoneKey === "pesagem_d30") && status === "agendado";
}

function JourneyItemAction({ item, calfId, processing, onExecute }: {
  item: AgendaItem;
  calfId: string;
  processing: boolean;
  onExecute: (item: AgendaItem) => Promise<void>;
}) {
  if (item.status === "agendado" && item.dominio === "sanitario") {
    return <Button variant="outline" size="sm" asChild>
      <Link to={`/protocolos-sanitarios?tab=agenda&animalId=${calfId}`}>Consultar na Central Sanitária</Link>
    </Button>;
  }
  if (item.status === "agendado") {
    return <Button size="sm" onClick={() => onExecute(item)} disabled={processing}>
      {processing ? "Executando..." : "Executar etapa"}
    </Button>;
  }
  if (item.source_evento_id) {
    return <Button variant="outline" size="sm" asChild>
      <Link to={`/eventos?eventoId=${item.source_evento_id}`}>Ver evento gerado</Link>
    </Button>;
  }
  return null;
}

export default function AnimalCriaInicial() {
  const { farmMeasurementConfig, farmLifecycleConfig, activeFarmId, user, role } = useAuth();
  const context = useRef({ fazendaId: activeFarmId, userId: user?.id ?? null, role });
  context.current = { fazendaId: activeFarmId, userId: user?.id ?? null, role };
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [draft, setDraft] = useState<CalfInitialDraft | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [followupDrafts, setFollowupDrafts] = useState<Record<string, { peso: string; date: string }>>({});
  const [savingWeight, setSavingWeight] = useState<string | null>(null);
  const [processingJourneyItemIds, setProcessingJourneyItemIds] = useState<
    Set<string>
  >(new Set());
  const [actionDrafts, setActionDrafts] = useState<
    Record<string, JourneyActionDraft>
  >({});

  const calf = useLiveQuery(
    () => (id ? db.state_animais.get(id) : undefined),
    [id],
  );
  const mother = useLiveQuery(
    () => (calf?.mae_id ? db.state_animais.get(calf.mae_id) : null),
    [calf?.mae_id],
  );
  const father = useLiveQuery(
    () => (calf?.pai_id ? db.state_animais.get(calf.pai_id) : null),
    [calf?.pai_id],
  );
  const lotes = useLiveQuery(async () => {
    if (!calf?.fazenda_id) return [];

    return await db.state_lotes
      .where("fazenda_id")
      .equals(calf.fazenda_id)
      .filter((lote) => lote.status === "ativo" && !lote.deleted_at)
      .sortBy("nome");
  }, [calf?.fazenda_id]);
  const pastos = useLiveQuery(async () => {
    if (!calf?.fazenda_id) return [];

    return await db.state_pastos
      .where("fazenda_id")
      .equals(calf.fazenda_id)
      .filter((pasto) => !pasto.deleted_at)
      .sortBy("nome");
  }, [calf?.fazenda_id]);
  const journeyData = useLiveQuery(async () => {
    if (!id) return { items: [] as AgendaItem[], events: [] };
    const items = await db.state_agenda_itens
      .where("animal_id")
      .equals(id)
      .filter((item) => !item.deleted_at && isCalfJourneyAgendaItem(item))
      .sortBy("data_prevista");
    const events = await db.event_eventos.where("animal_id").equals(id).toArray();
    return { items, events };
  }, [id]);
  const journeyAgendaItems = journeyData?.items;
  const weightPresentation = useAnimalWeightPresentation(
    calf,
    calf?.fazenda_id,
  );
  const historicoPeso = buildAnimalWeightHistory(weightPresentation);
  const timeline = useLiveQuery<TimelineItem[]>(async () => {
    if (!calf?.id) return [];

    const items: TimelineItem[] = [];
    const birthEventId = getBirthEventId(calf.payload);

    if (birthEventId) {
      const birthEvent = await db.event_eventos.get(birthEventId);
      if (birthEvent) {
        items.push({
          id: `birth-${birthEvent.id}`,
          occurredAt: birthEvent.occurred_at,
          title: "Nascimento / parto",
          detail: mother
            ? `Criada a partir do parto da matriz ${mother.identificacao}.`
            : "Cria gerada no parto.",
          tone: "bg-rose-500",
        });
      }
    }

    const ownEvents = await db.event_eventos
      .where("animal_id")
      .equals(calf.id)
      .filter((event) => !event.deleted_at)
      .toArray();

    const enriched = await Promise.all(
      ownEvents.map(async (event) => {
        if (event.dominio === "pesagem") {
          const details = await db.event_eventos_pesagem.get(event.id);
          return {
            id: event.id,
            occurredAt: event.occurred_at,
            title: "Pesagem",
            detail: details?.peso_kg
              ? formatWeight(details.peso_kg, farmMeasurementConfig.weight_unit)
              : event.observacoes || "Pesagem registrada.",
            tone: "bg-emerald-500",
          } satisfies TimelineItem;
        }

        if (event.dominio === "sanitario") {
          const details = await db.event_eventos_sanitario.get(event.id);
          return {
            id: event.id,
            occurredAt: event.occurred_at,
            title:
              details?.produto === "Cura de umbigo"
                ? "Cura do umbigo"
                : "Manejo sanitario",
            detail:
              details?.produto || event.observacoes || "Sem detalhe adicional.",
            tone: "bg-blue-500",
          } satisfies TimelineItem;
        }

        if (event.dominio === "nutricao") {
          const details = await db.event_eventos_nutricao.get(event.id);
          return {
            id: event.id,
            occurredAt: event.occurred_at,
            title:
              details?.alimento_nome === "Desmame"
                ? "Desmame"
                : "Manejo nutricional",
            detail:
              details?.alimento_nome ||
              event.observacoes ||
              "Sem detalhe adicional.",
            tone: "bg-amber-500",
          } satisfies TimelineItem;
        }

        return {
          id: event.id,
          occurredAt: event.occurred_at,
          title: event.dominio,
          detail: event.observacoes || "Manejo registrado para a cria.",
          tone: "bg-slate-500",
        } satisfies TimelineItem;
      }),
    );

    return [...items, ...enriched].sort((left, right) =>
      left.occurredAt.localeCompare(right.occurredAt),
    );
  }, [calf?.id, calf?.payload, mother?.identificacao]);

  const fallbackLoteId =
    calf?.lote_id ?? mother?.lote_id ?? null;
  const pastoById = useMemo(
    () => new Map((pastos ?? []).map((pasto) => [pasto.id, pasto])),
    [pastos],
  );
  const categoriaLabel = calf
    ? deriveAnimalTaxonomy(calf, {
        config: farmLifecycleConfig,
      }).display.categoria
    : null;
  const journeyStage = useMemo(
    () => (calf ? getCalfJourneyStage(calf, journeyAgendaItems ?? [], journeyData?.events ?? []) : null),
    [calf, journeyAgendaItems, journeyData],
  );
  const resumoPeso = buildAnimalWeightSummary(weightPresentation);

  useEffect(() => {
    if (!calf) return;
    setDraft(
      getInitialDraft(calf, fallbackLoteId, farmMeasurementConfig.weight_unit),
    );
  }, [calf, fallbackLoteId, farmMeasurementConfig.weight_unit]);
  useEffect(() => {
    if (!journeyAgendaItems) return;

    setActionDrafts((current) => {
      const next = { ...current };
      for (const item of journeyAgendaItems) {
        if (next[item.id]) continue;
        next[item.id] = {
          pesoKg: "",
          loteId: KEEP_CURRENT_LOTE,
          occurrenceDate: "",
        };
      }
      return next;
    });
  }, [journeyAgendaItems]);

  const neonatalSetup = calf ? getNeonatalSetup(calf.payload) : null;
  const backToMother = useMemo(() => {
    if (!mother) return "/animais";

    const params = new URLSearchParams();
    const eventId =
      searchParams.get("eventoId") ?? getBirthEventId(calf?.payload ?? {});
    if (eventId) {
      params.set("eventoId", eventId);
    }
    const criaIds = Array.from(
      new Set(
        searchParams
          .getAll("cria")
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    );
    if (criaIds.length > 0) {
      for (const criaId of criaIds) {
        params.append("cria", criaId);
      }
    } else if (calf?.id) {
      params.append("cria", calf.id);
    }

    return params.size > 0
      ? `/animais/${mother.id}/pos-parto?${params.toString()}`
      : `/animais/${mother.id}/pos-parto`;
  }, [mother, searchParams, calf?.id, calf?.payload]);

  const handleSave = async () => {
    if (isSaving) return;
    if (!calf || !mother || !draft) return;

    if (!draft.identificacao.trim()) {
      showError("A cria precisa de identificacao final.");
      return;
    }

    setIsSaving(true);
    try {
      const occurredAt = new Date().toISOString();
      const birthEventId = getBirthEventId(calf.payload);
      const { weighedCount, umbigoCount, agendaCount, sanitary } =
        await registerPostPartumGesture({
          fazendaId: calf.fazenda_id,
          weightUnit: farmMeasurementConfig.weight_unit,
          mother: {
            id: mother.id,
            identificacao: mother.identificacao,
          },
          calves: [calf],
          drafts: [draft],
          occurredAt,
          birthEventId,
          existingAgendaItems: journeyAgendaItems ?? [],
        }, () => context.current);
      showSuccess(
        `Ficha inicial salva. ${
          weighedCount > 0 ? `${weighedCount} pesagem inicial registrada. ` : ""
        }${
          umbigoCount > 0 ? `${umbigoCount} cura de umbigo registrada. ` : ""
        }${
          agendaCount > 0
            ? `${agendaCount} etapa(s) ate o desmame criada(s). `
            : ""
        }Sincronizacao pendente.`,
      );
      if (sanitary.unavailable > 0) showError("O planejamento sanitário está indisponível neste contexto. Nenhuma nova atividade sanitária foi criada. Os fatos registrados foram preservados.");
    } catch {
      showError("Erro ao salvar a ficha inicial da cria.");
    } finally {
      setIsSaving(false);
    }
  };
  const handleJourneyMilestone = async (item: AgendaItem) => {
    if (!calf) return;
    if (processingJourneyItemIds.has(item.id)) return;

    const itemDraft = actionDrafts[item.id] ?? {
      pesoKg: "",
      loteId: KEEP_CURRENT_LOTE,
      occurrenceDate: "",
    };

    setProcessingJourneyItemIds((current) => {
      const next = new Set(current);
      next.add(item.id);
      return next;
    });

    try {
      const result = await registerCalfJourneyGesture({
        fazendaId: calf.fazenda_id,
        calfId: calf.id,
        agendaId: item.id,
        occurrenceDate: itemDraft.occurrenceDate || undefined,
        pesoKg: parseWeightInput(
          itemDraft.pesoKg,
          farmMeasurementConfig.weight_unit,
        ),
        destinationLoteId:
          itemDraft.loteId === KEEP_CURRENT_LOTE
            ? null
            : itemDraft.loteId,
      }, () => context.current);
      showSuccess(result.replayed
        ? "Este comando já está registrado. Acompanhe o resultado na Sincronização."
        : "Registro salvo neste dispositivo. Sincronização pendente.");
    } catch (error) {
      if (error instanceof Error) {
        showError(error.message);
        return;
      }
      showError("Falha ao executar etapa da cria.");
    } finally {
      setProcessingJourneyItemIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  };

  const handleFollowupWeight = async (milestone: "pesagem_d90" | "pesagem_pre_desmame") => {
    if (!calf || savingWeight) return;
    const draftWeight = followupDrafts[milestone] ?? { peso: "", date: "" };
    const weight = parseWeightInput(draftWeight.peso, farmMeasurementConfig.weight_unit);
    if (weight === null || weight <= 0 || !draftWeight.date) { showError("Informe o peso e a data da pesagem."); return; }
    setSavingWeight(milestone);
    try {
      await registerCalfFollowupWeight({ fazendaId: calf.fazenda_id, calfId: calf.id, milestone, pesoKg: weight, occurrenceDate: draftWeight.date }, () => context.current);
      showSuccess("Pesagem salva neste aparelho; a sincronização ocorrerá quando disponível.");
    } catch (error) { showError(error instanceof Error ? error.message : "Não foi possível registrar a pesagem."); }
    finally { setSavingWeight(null); }
  };

  if (!calf) {
    return (
      <div className="space-y-5">
        <div className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-8 w-64" />
          <div className="flex gap-2">
            <Skeleton className="h-6 w-32 rounded-full" />
            <Skeleton className="h-6 w-40 rounded-full" />
          </div>
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <Skeleton className="h-48 rounded-xl" />
          <Skeleton className="h-48 rounded-xl" />
        </div>
      </div>
    );
  }

  if (!wasGeneratedFromBirthEvent(calf.payload) && !calf.mae_id) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            Ficha inicial disponivel apenas para crias vinculadas
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button asChild>
            <Link to={`/animais/${calf.id}`}>
              Voltar para a ficha do animal
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <CalfSanitaryAgenda fazendaId={activeFarmId === calf.fazenda_id ? activeFarmId : null} animalIds={[calf.id]} />
      <PageIntro
        variant="plain"
        eyebrow="Cria"
        title={`Jornada inicial da cria ${calf.identificacao}`}
        meta={
          <>
            <StatusBadge tone="neutral">Rotina dedicada da cria</StatusBadge>
            <StatusBadge
              tone={
                hasPendingNeonatalSetup(calf.payload) ? "warning" : "success"
              }
            >
              {hasPendingNeonatalSetup(calf.payload)
                ? "Ajustes iniciais pendentes"
                : "Crescimento inicial em acompanhamento"}
            </StatusBadge>
            {journeyStage ? (
              <StatusBadge tone="info">{journeyStage.label}</StatusBadge>
            ) : null}
          </>
        }
        actions={
          <>
            <Button variant="outline" onClick={() => navigate(backToMother)}>
              <ChevronLeft className="mr-2 h-4 w-4" />
              Seguir pós-parto
            </Button>
            <Button variant="outline" asChild>
              <Link to={`/animais/${calf.id}`}>Abrir ficha completa</Link>
            </Button>
          </>
        }
      />

      <section className="grid gap-4 xl:grid-cols-[1.15fr_0.85fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HeartPulse className="h-5 w-5 text-emerald-700" />
              Fechamento inicial da cria
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            {draft && mother ? (
              <CalfInitialEditor
                calf={calf}
                draft={draft}
                mother={mother}
                father={father}
                categoriaLabel={categoriaLabel}
                lotes={lotes ?? []}
                pastoById={pastoById}
                weightUnit={farmMeasurementConfig.weight_unit}
                onChange={(patch) =>
                  setDraft((current) =>
                    current ? { ...current, ...patch } : current,
                  )
                }
                action={
                  <Button onClick={handleSave} disabled={isSaving}>
                    {isSaving ? "Salvando..." : "Salvar ficha inicial"}
                  </Button>
                }
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                Carregando contexto da cria...
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Dna className="h-5 w-5 text-slate-700" />
              Vinculos e contexto
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <AnimalKinshipBadges mother={mother} father={father} />
            <div className="space-y-2 text-sm text-muted-foreground">
              {mother && <p>Matriz: {mother.identificacao}</p>}
              {father && <p>Pai: {father.identificacao}</p>}
              <p>Categoria atual: {categoriaLabel ?? "Nao classificada"}</p>
            </div>

            <div className="rounded-xl border bg-muted/20 p-4">
              <p className="text-xs uppercase text-muted-foreground">
                Resumo neonatal
              </p>
              <div className="mt-2 space-y-1 text-sm">
                <p>
                  Primeira pesagem:{" "}
                  {typeof neonatalSetup?.initial_weight_kg === "number"
                    ? formatWeight(
                        neonatalSetup.initial_weight_kg,
                        farmMeasurementConfig.weight_unit,
                      )
                    : "Nao registrada"}
                </p>
                <p>
                  Cura do umbigo:{" "}
                  {neonatalSetup?.umbigo_curado_at
                    ? formatDate(neonatalSetup.umbigo_curado_at)
                    : "Nao registrada"}
                </p>
                <p>Marcos na agenda: {(journeyAgendaItems ?? []).length}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-4 xl:grid-cols-[1.05fr_0.95fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-sky-700" />
              Trilha da cria ate o desmame
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {(journeyAgendaItems ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Salve a ficha inicial para gerar os marcos automaticos da cria.
              </p>
            ) : (
              (journeyAgendaItems ?? []).map((item) => {
                const milestoneKey = getCalfJourneyMilestoneKey(item);
                const itemDraft = actionDrafts[item.id] ?? {
                  pesoKg: "",
                  loteId: KEEP_CURRENT_LOTE,
                  occurrenceDate: "",
                };
                const requiresWeight = showJourneyWeight(milestoneKey, item.status);
                const isWeaning = milestoneKey === "desmame";

                return (
                  <div
                    key={item.id}
                    className="rounded-xl border p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-medium">
                          {journeyItemLabel(item)}
                        </p>
                        <p className="text-sm text-muted-foreground">
                          Previsto para {formatDate(item.data_prevista)}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Badge
                          variant="outline"
                          className={
                            item.status === "concluido"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                              : "border-amber-200 bg-amber-50 text-amber-800"
                          }
                        >
                          {journeyStatusLabel(item.status)}
                        </Badge>
                        <Badge variant="outline">{item.dominio}</Badge>
                      </div>
                    </div>

                    {item.status === "agendado" && (requiresWeight || isWeaning) && (
                      <div className="space-y-2">
                        <Label htmlFor={`journey-date-${item.id}`}>Data da ocorrência</Label>
                        <Input id={`journey-date-${item.id}`} type="date" min={calf.data_nascimento ?? undefined}
                          value={itemDraft.occurrenceDate} onChange={(event) => setActionDrafts((current) => ({
                            ...current, [item.id]: { ...itemDraft, occurrenceDate: event.target.value },
                          }))} />
                        <p className="text-xs text-muted-foreground">Deixe em branco para registrar a ocorrência agora.</p>
                      </div>
                    )}
                    {requiresWeight && (
                      <div className="space-y-2">
                        <Label htmlFor={`journey-weight-${item.id}`}>
                          Peso (
                          {getWeightUnitLabel(
                            farmMeasurementConfig.weight_unit,
                          )}
                          )
                        </Label>
                        <Input
                          id={`journey-weight-${item.id}`}
                          type="number"
                          min="0"
                          step={getWeightInputStep(
                            farmMeasurementConfig.weight_unit,
                          )}
                          inputMode="decimal"
                          value={itemDraft.pesoKg}
                          onChange={(event) =>
                            setActionDrafts((current) => ({
                              ...current,
                              [item.id]: {
                                ...itemDraft,
                                pesoKg: event.target.value,
                              },
                            }))
                          }
                          placeholder={
                            farmMeasurementConfig.weight_unit === "arroba"
                              ? "Ex: 3,89"
                              : "Ex: 58,4"
                          }
                        />
                      </div>
                    )}

                    {isWeaning && item.status === "agendado" && (
                      <div className="space-y-2">
                        <Label>Lote de destino apos desmame</Label>
                        <Select
                          value={itemDraft.loteId}
                          onValueChange={(value) =>
                            setActionDrafts((current) => ({
                              ...current,
                              [item.id]: {
                                ...itemDraft,
                                loteId: value,
                              },
                            }))
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={KEEP_CURRENT_LOTE}>
                              Manter lote atual
                            </SelectItem>
                            {(lotes ?? []).map((lote) => (
                              <SelectItem key={lote.id} value={lote.id}>
                                {lote.nome}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <JourneyItemAction item={item} calfId={calf.id}
                        processing={processingJourneyItemIds.has(item.id)} onExecute={handleJourneyMilestone} />
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HeartPulse className="h-5 w-5 text-slate-700" />
              Leitura da fase atual
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {journeyStage && (
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs uppercase text-muted-foreground">
                  Estagio de vida da jornada
                </p>
                <p className="mt-1 text-xl font-semibold">
                  {journeyStage.label}
                </p>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs uppercase text-muted-foreground">
                  Pendentes abertas
                </p>
                <p className="mt-1 text-xl font-semibold">
                  {
                    (journeyAgendaItems ?? []).filter(
                      (item) => item.status === "agendado",
                    ).length
                  }
                </p>
              </div>
              <div className="rounded-xl border bg-muted/20 p-4">
                <p className="text-xs uppercase text-muted-foreground">
                  Marcos concluidos
                </p>
                <p className="mt-1 text-xl font-semibold">
                  {
                    (journeyAgendaItems ?? []).filter(
                      (item) => item.status === "concluido",
                    ).length
                  }
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-4 xl:grid-cols-[1fr_0.95fr]">
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-3">
              <CardTitle className="flex items-center gap-2">
                <Scale className="h-5 w-5 text-emerald-700" />
                Acompanhamento inicial de peso
              </CardTitle>
              <AnimalWeightVariationBadge
                variationKg={resumoPeso?.variacaoKg}
                weightUnit={farmMeasurementConfig.weight_unit}
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {([ ["pesagem_d90", "Pesagem D90"], ["pesagem_pre_desmame", "Pesagem pré-desmame"] ] as const).map(([key, label]) => {
              const weightDraft = followupDrafts[key] ?? { peso: "", date: "" };
              return <div key={key} className="rounded-xl border p-3 space-y-2">
                <p className="font-medium">{label}</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="space-y-1 text-sm">Data da pesagem
                    <Input type="date" min={calf.data_nascimento ?? undefined} value={weightDraft.date} onChange={event => { const date = event.target.value; setFollowupDrafts(current => ({ ...current, [key]: { ...(current[key] ?? { peso: "", date: "" }), date } })); }} />
                  </label>
                  <label className="space-y-1 text-sm">Peso ({getWeightUnitLabel(farmMeasurementConfig.weight_unit)})
                    <Input type="number" min="0" step={getWeightInputStep(farmMeasurementConfig.weight_unit)} value={weightDraft.peso} onChange={event => { const peso = event.target.value; setFollowupDrafts(current => ({ ...current, [key]: { ...(current[key] ?? { peso: "", date: "" }), peso } })); }} />
                  </label>
                </div>
                <Button type="button" variant="outline" disabled={Boolean(savingWeight)} onClick={() => handleFollowupWeight(key)}>Registrar {label.toLowerCase()}</Button>
              </div>;
            })}
            {historicoPeso && historicoPeso.length > 0 ? (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border bg-muted/20 p-3">
                    <p className="text-xs uppercase text-muted-foreground">
                      Pesagens
                    </p>
                    <p className="mt-1 text-xl font-semibold">
                      {resumoPeso?.totalPesagens ?? 0}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {resumoPeso?.gmdStatus === "CALCULATED"
                        ? "Confiabilidade nao classificada; uso operacional nao autorizado."
                        : "Indisponivel: evidencia insuficiente ou conflitante."}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-muted/20 p-3">
                    <p className="text-xs uppercase text-muted-foreground">
                      Primeiro registro
                    </p>
                    <p className="mt-1 text-xl font-semibold">
                      {resumoPeso
                        ? formatWeight(
                            resumoPeso.primeiro.pesoKg,
                            farmMeasurementConfig.weight_unit,
                          )
                        : "-"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {resumoPeso?.primeiro.dataLabel ?? "Sem data"}
                    </p>
                  </div>
                  <div className="rounded-xl border bg-muted/20 p-3">
                    <p className="text-xs uppercase text-muted-foreground">
                      GMD
                    </p>
                    <p className="mt-1 text-xl font-semibold">
                      {formatWeightPerDay(
                        resumoPeso?.ganhoMedioDiaKg,
                        farmMeasurementConfig.weight_unit,
                      )}
                    </p>
                  </div>
                </div>

                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={historicoPeso}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis
                        dataKey="dataLabel"
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        tickLine={false}
                        axisLine={false}
                        width={56}
                        tickFormatter={(value) =>
                          formatWeightValue(
                            value,
                            farmMeasurementConfig.weight_unit,
                          )
                        }
                      />
                      <Tooltip
                        formatter={(value: number) => [
                          formatWeight(
                            value,
                            farmMeasurementConfig.weight_unit,
                          ),
                          "Peso",
                        ]}
                        labelFormatter={(label) => `Data: ${label}`}
                      />
                      <Line
                        type="monotone"
                        dataKey="pesoKg"
                        stroke="#059669"
                        strokeWidth={3}
                        dot={{ r: 4 }}
                        activeDot={{ r: 6 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Sem pesagens suficientes para acompanhar a curva inicial.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <History className="h-5 w-5 text-primary" />
              Timeline da cria
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="ml-4 space-y-5 border-l-2 border-muted pl-4">
              {(timeline ?? []).length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">
                  Nenhum marco registrado ainda.
                </p>
              ) : (
                (timeline ?? []).map((item) => (
                  <div key={item.id} className="relative">
                    <div
                      className={`absolute -left-[25px] h-4 w-4 rounded-full border-2 border-background ${item.tone}`}
                    />
                    <div className="mb-1 flex items-start justify-between gap-3">
                      <h4 className="text-sm font-bold">{item.title}</h4>
                      <span className="rounded bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                        {formatDate(item.occurredAt)}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {item.detail}
                    </p>
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
