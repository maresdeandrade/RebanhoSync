import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type {
  ReproTipoEnum,
  Animal,
  SanitarioCaso,
  Insumo,
  InsumoLote,
} from "@/lib/offline/types";
import { RegistrarInventorySection } from "@/pages/Registrar/components/RegistrarInventorySection";
import {
  RegistrarComercialSection,
  type ComercialFormData,
} from "@/pages/Registrar/components/RegistrarComercialSection";
import { calculateCommercialOperation } from "@/lib/comercial/commercialOperation";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { Badge } from "@/components/ui/badge";
import { showSuccess, showError } from "@/utils/toast";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ChevronRight, ChevronLeft, Check, Info, MapPin } from "lucide-react";
import { useLotes } from "@/hooks/useLotes";
import { useAuth } from "@/hooks/useAuth";
import { db } from "@/lib/offline/db";
import { buildEventGesture } from "@/lib/events/buildEventGesture";
import { getWeightUnitLabel, parseWeightInput } from "@/lib/format/weight";
import { cn } from "@/lib/utils";
import { buildBiosecurityOccurrenceEventInput } from "@/lib/sanitario/compliance/biosecurityOccurrence";
import { buildRegulatoryOperationalReadModel } from "@/lib/sanitario/compliance/regulatoryReadModel";
import {
  filterRegistrarAnimalsBySearch,
  resolveSelectedVisibleCount,
} from "@/pages/Registrar/helpers/animalSelection";
import { resolveSelectedRecordsByIds } from "@/pages/Registrar/helpers/selectContext";
import {
  buildBaseActionStepIssues,
  buildInventoryActionStepIssues,
  composeRegistrarActionStepIssues,
} from "@/pages/Registrar/helpers/actionStepIssues";
import { resolveRegistrarFinancialFinalizePlan } from "@/pages/Registrar/helpers/financialFinalize";
import {
  isRegistrarFinancialFlow,
  resolveRegistrarNonFinancialFinalizePlan,
} from "@/pages/Registrar/effects/nonFinancialFinalize";
import { loadRegistrarAnimalsMap } from "@/pages/Registrar/effects/animalLookup";
import { loadRegistrarSanitaryFinalizeContext } from "@/pages/Registrar/effects/sanitaryContext";
import {
  loadRegistrarAnimaisNoLoteEffect,
  loadRegistrarBullByIdEffect,
  loadRegistrarContrapartesEffect,
  loadRegistrarRegulatorySurfaceSourceEffect,
  loadRegistrarSingleActiveBullInLoteEffect,
} from "@/pages/Registrar/effects/localQueries";
import { runRegistrarFinalizeGestureEffect } from "@/pages/Registrar/effects/finalizeGesture";
import { FinanceiroResumoConfirmacao } from "@/pages/Registrar/components/FinanceiroResumoConfirmacao";
import { RegistrarFinanceiroSection } from "@/pages/Registrar/components/RegistrarFinanceiroSection";
import { ReproducaoResumoConfirmacao } from "@/pages/Registrar/components/ReproducaoResumoConfirmacao";
import { TransitChecklistResumoConfirmacao } from "@/pages/Registrar/components/TransitChecklistResumoConfirmacao";
import { ConfirmacaoResumoBase } from "@/pages/Registrar/components/ConfirmacaoResumoBase";
import { PesagemResumoConfirmacao } from "@/pages/Registrar/components/PesagemResumoConfirmacao";
import { RegistrarManejoActionsGrid } from "@/pages/Registrar/components/RegistrarManejoActionsGrid";
import { RegistrarSelectTargetStep } from "@/pages/Registrar/components/RegistrarSelectTargetStep";
import { RegistrarSanitarioSection } from "@/pages/Registrar/components/RegistrarSanitarioSection";
import { RegistrarPesagemSection } from "@/pages/Registrar/components/RegistrarPesagemSection";
import { RegistrarMovimentacaoSection } from "@/pages/Registrar/components/RegistrarMovimentacaoSection";
import { RegistrarNutricaoSection } from "@/pages/Registrar/components/RegistrarNutricaoSection";
import { RegistrarReproducaoSection } from "@/pages/Registrar/components/RegistrarReproducaoSection";
import { RegistrarEccSection } from "@/pages/Registrar/components/RegistrarEccSection";
import { useRegistrarSanitarioPackage } from "@/pages/Registrar/components/useRegistrarSanitarioPackage";
import { useRegistrarFinanceiroPackage } from "@/pages/Registrar/components/useRegistrarFinanceiroPackage";
import {
  buildRegistrarFinalizeSuccessMessage,
  buildRegistrarPostFinalizeNavigationPath,
} from "@/pages/Registrar/helpers/finalizeOutcome";
import {
  REGISTRATION_STEPS,
  RegistrationStep,
  STEP_LABEL,
  useRegistrarStepFlow,
} from "@/pages/Registrar/useRegistrarStepFlow";
import { parseRegistrarQueryState } from "@/pages/Registrar/helpers/registrarQueryState";
import { resolveSanitaryDefaultDose } from "@/lib/inventory/sanitaryDefaults";
import { resolveRegistrarDisplayContext } from "@/pages/Registrar/helpers/registrarContextResolver";
import { createRegistrarFinalizeController } from "@/pages/Registrar/createRegistrarFinalizeController";
import {
  resolveRegistrarFinalizeOpsIssue,
  resolveRegistrarFinalizeCatchIssue,
} from "@/pages/Registrar/helpers/finalizeGuards";
import {
  buildRegistrarAgendaCompletionOp,
  resolveRegistrarDistinctAnimalIds,
  resolveRegistrarTargetAnimalIds,
} from "@/pages/Registrar/helpers/plan";
import {
  isQuickActionKey,
  useRegistrarQuickActionPolicy,
} from "@/pages/Registrar/useRegistrarQuickActionPolicy";
import {
  resolveCommercialFormIssue,
  type RegistrarTargetMode,
} from "@/pages/Registrar/helpers/commercialForm";
import { parseOptionalCommercialNumber } from "@/pages/Registrar/helpers/commercialLineDistribution";
import { resolveAnimalClassificationSnapshot } from "@/lib/animals/classificationSnapshot";
import {
  calculateCommercialPricingLine,
  resolveCommercialWeightUnit,
  sumCommercialPricingValues,
} from "@/lib/comercial/commercialPricing";
import {
  resolveFinanceiroNaturezaLabel,
  supportsDraftAnimalsInFinanceiroNatureza,
} from "@/pages/Registrar/helpers/financialNature";
import { useRegistrarActionSectionState } from "@/pages/Registrar/useRegistrarActionSectionState";
import { useRegistrarShellState } from "@/pages/Registrar/useRegistrarShellState";
import { RegistrarContextSummary } from "@/pages/Registrar/components/RegistrarContextSummary";
import { RegistrarStickyActionBar } from "@/pages/Registrar/components/RegistrarStickyActionBar";
import { RegistrarStepIndicator } from "@/pages/Registrar/components/RegistrarStepIndicator";

const SEM_LOTE_OPTION = "__sem_lote__";

const isReproTipoEnum = (value: string | null): value is ReproTipoEnum =>
  value === "cobertura" ||
  value === "IA" ||
  value === "diagnostico" ||
  value === "parto" ||
  value === "aborto";

const BullNameDisplay = ({ machoId }: { machoId: string }) => {
  const bull = useLiveQuery(
    () => loadRegistrarBullByIdEffect({ machoId }),
    [machoId],
  );
  if (!bull)
    return <span className="font-bold truncate max-w-[150px]">{machoId}</span>;
  return (
    <span className="font-bold truncate max-w-[150px]">
      {bull.identificacao}
    </span>
  );
};

const Registrar = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [
    isRegisteringBiosecurityOccurrence,
    setIsRegisteringBiosecurityOccurrence,
  ] = useState(false);
  const [comercialData, setComercialData] = useState<ComercialFormData>({
    operationType: "compra",
    scope: "animal",
    occurredAt: new Date().toISOString().split("T")[0],
    quantidadeAnimais: "1",
    commercialWeightTotal: "",
    valorBruto: "",
    frete: "",
    comissao: "",
    descontos: "",
    taxasImpostos: "",
    bonificacoes: "",
    contraparteId: "none",
    financeTransactionId: "none",
    observacoes: "",
    pesosPorAnimal: {},
    valoresPorAnimal: {},
    newAnimals: [
      {
        localId: crypto.randomUUID(),
        identificacao: "",
        sexo: "F",
        especie: null,
        raca: null,
        dataNascimento: "",
        dataEntrada: null,
        commercialWeight: null,
        valorIndividual: null,
      },
    ],
    commonSpecies: "none",
    commonBreed: "none",
    commonEntryDate: new Date().toISOString().split("T")[0],
    saleSnapshotIds: [],
    purchaseDestinationLotId: "",
    pricingMode: "per_head",
    pricePerArroba: "",
    arrobaBasis: null,
    carcassYieldPercent: "",
  });
  const commercialWeightUnit = resolveCommercialWeightUnit(
    comercialData.pricingMode,
    comercialData.arrobaBasis,
  );
  const [targetMode, setTargetMode] = useState<RegistrarTargetMode | null>(
    "existing",
  );
  const [contextAnimalId, setContextAnimalId] = useState("");
  const [contextLoteId, setContextLoteId] = useState("");
  const [contextPastoId, setContextPastoId] = useState("");
  const [sanitarioCasoId, setSanitarioCasoId] = useState("");
  const [abrirCasoClinico, setAbrirCasoClinico] = useState(false);
  const [clinicalProtocolRef, setClinicalProtocolRef] = useState<{
    protocolId: string | null;
    itemId: string | null;
  }>({ protocolId: null, itemId: null });
  const [showTechDetails, setShowTechDetails] = useState(false);
  // Estados para Baixa Automática de Insumos/Estoque
  const [gerarBaixaEstoque, setGerarBaixaEstoque] = useState(false);
  const [selectedInsumoId, setSelectedInsumoId] = useState("");
  const [selectedInsumoLoteId, setSelectedInsumoLoteId] = useState("");
  const [quantidadeConsumida, setQuantidadeConsumida] = useState("");
  const [doseSanitaria, setDoseSanitaria] = useState(
    resolveSanitaryDefaultDose,
  );
  const [doseUnidadeSanitaria, setDoseUnidadeSanitaria] = useState("dose");
  const [viaAplicacaoSanitaria, setViaAplicacaoSanitaria] = useState("");
  const [insumoRef, setInsumoRef] = useState<Insumo | null>(null);
  const [loteRef, setLoteRef] = useState<InsumoLote | null>(null);

  // Resetar estados de estoque ao mudar tipoManejo (movido abaixo para evitar TDZ)

  const {
    user,
    activeFarmId,
    role,
    farmMeasurementConfig,
    farmLifecycleConfig,
  } = useAuth();
  const shellState = useRegistrarShellState({
    semLoteOption: SEM_LOTE_OPTION,
  });
  const {
    tipoManejo,
    setTipoManejo,
    selectedLoteId,
    setSelectedLoteId,
    selectedLoteIdNormalized,
    selectedAnimais,
    setSelectedAnimais,
    animalSearch,
    setAnimalSearch,
    sourceTaskId,
    setSourceTaskId,
    pesagemData,
    setPesagemData,
    eccData,
    setEccData,
    eccObservacoes,
    setEccObservacoes,
    movimentacaoData,
    setMovimentacaoData,
    nutricaoData,
    setNutricaoData,
    reproducaoData,
    setReproducaoData,
    partoRequiresSingleMatrix,
    nutricaoAlimentoMissing,
    nutricaoQuantidadeInvalida,
    movimentacaoSemDestino,
    movimentacaoDestinoIgualOrigem,
    onSelectedLoteIdChange,
    onSelectVisibleAnimais,
    onToggleAnimalSelection,
    clearSelectedAnimais,
  } = shellState;

  // Resetar estados de estoque ao mudar tipoManejo
  useEffect(() => {
    setGerarBaixaEstoque(false);
    setSelectedInsumoId("");
    setSelectedInsumoLoteId("");
    setQuantidadeConsumida("");
    setDoseSanitaria(resolveSanitaryDefaultDose());
    setDoseUnidadeSanitaria("dose");
    setViaAplicacaoSanitaria("");
    setInsumoRef(null);
    setLoteRef(null);
  }, [
    tipoManejo,
    setGerarBaixaEstoque,
    setSelectedInsumoId,
    setSelectedInsumoLoteId,
    setQuantidadeConsumida,
    setDoseSanitaria,
    setDoseUnidadeSanitaria,
    setViaAplicacaoSanitaria,
    setInsumoRef,
    setLoteRef,
  ]);

  const parseUserWeight = useCallback(
    (value: string) =>
      parseWeightInput(value, farmMeasurementConfig.weight_unit),
    [farmMeasurementConfig.weight_unit],
  );

  // TD-014: Validar peso > 0 no frontend para pesagem
  const isPesagemValid = selectedAnimais.every((id) => {
    const weightStr = pesagemData[id];
    if (!weightStr || weightStr.trim() === "") return false;
    const weight = parseUserWeight(weightStr);
    return weight !== null && weight > 0;
  });

  // P2.4 FIX: Use centralized useLotes hook
  const lotes = useLotes();
  const regulatorySurfaceSource = useLiveQuery(
    () =>
      loadRegistrarRegulatorySurfaceSourceEffect({
        activeFarmId: activeFarmId ?? null,
      }),
    [activeFarmId],
  );
  const regulatoryReadModel = useMemo(
    () =>
      buildRegulatoryOperationalReadModel(regulatorySurfaceSource ?? undefined),
    [regulatorySurfaceSource],
  );
  const selectedLoteLabel =
    selectedLoteId === SEM_LOTE_OPTION
      ? "Sem lote"
      : (lotes?.find((l) => l.id === selectedLoteId)?.nome ?? "-");
  const selectedLoteForBiosecurity =
    selectedLoteIdNormalized && selectedLoteIdNormalized !== SEM_LOTE_OPTION
      ? (lotes?.find((lote) => lote.id === selectedLoteIdNormalized) ?? null)
      : null;
  const pesagemAnimaisInvalidos = selectedAnimais.filter((id) => {
    const weightStr = pesagemData[id];
    if (!weightStr || weightStr.trim() === "") return true;
    const weight = parseUserWeight(weightStr);
    return weight === null || weight <= 0;
  });
  const isSingleAnimal = selectedAnimais.length === 1;
  const validateLocalEccValue = (valStr: string) => {
    if (!valStr || valStr.trim() === "")
      return { isValid: true, isEmpty: true };
    const num = Number(valStr);
    if (isNaN(num) || num < 1.0 || num > 5.0) {
      return { isValid: false, isEmpty: false };
    }
    const diff = (num - 1.0) / 0.25;
    const stepDiff = Math.abs(diff - Math.round(diff));
    return { isValid: stepDiff <= 1e-9, isEmpty: false };
  };
  const eccAnimaisInvalidos = selectedAnimais.filter((id) => {
    const val = eccData[id] || "";
    const { isValid, isEmpty } = validateLocalEccValue(val);
    if (isSingleAnimal) {
      return isEmpty || !isValid;
    } else {
      return !isEmpty && !isValid;
    }
  });
  const hasAtLeastOneValidEcc = selectedAnimais.some((id) => {
    const val = eccData[id] || "";
    const { isValid, isEmpty } = validateLocalEccValue(val);
    return !isEmpty && isValid;
  });
  const animaisNoLote = useLiveQuery(
    () =>
      loadRegistrarAnimaisNoLoteEffect({
        selectedLoteId,
        semLoteOption: SEM_LOTE_OPTION,
      }),
    [selectedLoteId],
  );
  const filteredAnimaisNoLote = useMemo(() => {
    return filterRegistrarAnimalsBySearch({
      animals: animaisNoLote ?? [],
      search: animalSearch,
    });
  }, [animalSearch, animaisNoLote]);
  const visibleAnimalIds = filteredAnimaisNoLote.map((animal) => animal.id);
  const selectedVisibleCount = resolveSelectedVisibleCount({
    selectedAnimalIds: selectedAnimais,
    visibleAnimalIds,
  });
  const selectedAnimaisDetalhes = useMemo(
    () =>
      resolveSelectedRecordsByIds({
        records: animaisNoLote ?? [],
        selectedIds: selectedAnimais,
      }),
    [animaisNoLote, selectedAnimais],
  );
  const activeClinicalCases = useLiveQuery(async () => {
    if (
      !activeFarmId ||
      tipoManejo !== "sanitario" ||
      selectedAnimais.length !== 1
    ) {
      return [] as SanitarioCaso[];
    }

    const animalId = selectedAnimais[0];
    const cases = await db.state_sanitario_casos
      .where("[fazenda_id+animal_id]")
      .equals([activeFarmId, animalId])
      .toArray();

    return cases
      .filter(
        (item) =>
          item.tipo === "clinico" &&
          (item.status === "aberto" || item.status === "em_acompanhamento") &&
          !item.deleted_at,
      )
      .sort((a, b) => b.opened_at.localeCompare(a.opened_at));
  }, [activeFarmId, selectedAnimais, tipoManejo]);
  const clinicalCaseOptions = useMemo(
    () =>
      (activeClinicalCases ?? []).map((item) => ({
        id: item.id,
        label:
          item.disease_name ||
          item.observacoes ||
          `Caso ${item.id.slice(0, 8)}`,
      })),
    [activeClinicalCases],
  );
  // Pre-fill previous ECC for selected animals to ease field recording
  const lastEccsForSelected = useLiveQuery(async () => {
    if (tipoManejo !== "ecc" || selectedAnimais.length === 0) {
      return {} as Record<string, number>;
    }
    const events = await db.event_eventos
      .where("animal_id")
      .anyOf(selectedAnimais)
      .toArray();
    const activeEvents = events.filter(
      (e) => !e.deleted_at && e.dominio === "ecc",
    );
    if (activeEvents.length === 0) return {} as Record<string, number>;

    const eventIds = activeEvents.map((e) => e.id);
    const eccDetails = await db.event_eventos_ecc
      .where("event_id")
      .anyOf(eventIds)
      .toArray();

    const eccMap = new Map(eccDetails.map((d) => [d.event_id, d.ecc]));
    const latestEccByAnimal: Record<string, number> = {};
    const latestEventByAnimal: Record<string, (typeof activeEvents)[0]> = {};

    for (const event of activeEvents) {
      const eccVal = eccMap.get(event.id);
      if (eccVal === undefined || eccVal === null) continue;

      const currentLatest = latestEventByAnimal[event.animal_id!];
      if (
        !currentLatest ||
        new Date(event.occurred_at) > new Date(currentLatest.occurred_at)
      ) {
        latestEventByAnimal[event.animal_id!] = event;
        latestEccByAnimal[event.animal_id!] = eccVal;
      }
    }
    return latestEccByAnimal;
  }, [selectedAnimais, tipoManejo]);

  const [eccInitializedIds, setEccInitializedIds] = useState<
    Record<string, boolean>
  >({});

  useEffect(() => {
    if (
      tipoManejo === "ecc" &&
      lastEccsForSelected &&
      Object.keys(lastEccsForSelected).length > 0
    ) {
      setEccData((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const [animalId, ecc] of Object.entries(lastEccsForSelected)) {
          if (!eccInitializedIds[animalId]) {
            next[animalId] = String(ecc);
            setEccInitializedIds((p) => ({ ...p, [animalId]: true }));
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [tipoManejo, lastEccsForSelected, eccInitializedIds, setEccData]);

  useEffect(() => {
    setEccInitializedIds((prev) => {
      const next = { ...prev };
      let changed = false;
      const selectedSet = new Set(selectedAnimais);
      for (const id of Object.keys(next)) {
        if (!selectedSet.has(id)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [selectedAnimais]);

  const hasRegistrarDisplayContext = Boolean(
    sourceTaskId || contextAnimalId || contextLoteId || contextPastoId,
  );
  const registrarContextRecords = useLiveQuery(async () => {
    if (!hasRegistrarDisplayContext) {
      return {
        agendaItem: null,
        animal: null,
        lote: null,
        pasto: null,
      };
    }

    const [agendaItem, animal, lote, pasto] = await Promise.all([
      sourceTaskId
        ? db.state_agenda_itens.get(sourceTaskId)
        : Promise.resolve(null),
      contextAnimalId
        ? db.state_animais.get(contextAnimalId)
        : Promise.resolve(null),
      contextLoteId ? db.state_lotes.get(contextLoteId) : Promise.resolve(null),
      contextPastoId
        ? db.state_pastos.get(contextPastoId)
        : Promise.resolve(null),
    ]);

    return {
      agendaItem: agendaItem ?? null,
      animal: animal ?? null,
      lote: lote ?? null,
      pasto: pasto ?? null,
    };
  }, [
    sourceTaskId,
    contextAnimalId,
    contextLoteId,
    contextPastoId,
    hasRegistrarDisplayContext,
  ]);
  const registrarDisplayContext = useMemo(
    () =>
      registrarContextRecords
        ? resolveRegistrarDisplayContext({
            sourceTaskId: sourceTaskId || null,
            animalId: contextAnimalId || null,
            loteId: contextLoteId || null,
            pastoId: contextPastoId || null,
            records: registrarContextRecords,
          })
        : [],
    [
      contextAnimalId,
      contextLoteId,
      contextPastoId,
      registrarContextRecords,
      sourceTaskId,
    ],
  );

  const biosecurityContext = useMemo(() => {
    const animalById = new Map(
      [...selectedAnimaisDetalhes, registrarContextRecords?.animal ?? null]
        .filter((animal): animal is Animal => Boolean(animal))
        .map((animal) => [animal.id, animal]),
    );
    const animalIds = Array.from(
      new Set(
        [
          ...selectedAnimais,
          contextAnimalId || null,
          registrarContextRecords?.agendaItem?.animal_id ?? null,
        ].filter((id): id is string => Boolean(id)),
      ),
    );
    const loteFromAgenda = registrarContextRecords?.agendaItem?.lote_id
      ? (lotes?.find(
          (lote) => lote.id === registrarContextRecords.agendaItem?.lote_id,
        ) ?? null)
      : null;
    const lote =
      selectedLoteForBiosecurity ??
      registrarContextRecords?.lote ??
      loteFromAgenda ??
      null;

    return {
      animals: animalIds.map((id) => {
        const animal = animalById.get(id);
        return {
          id,
          label: animal?.identificacao ?? `Animal ${id.slice(0, 8)}`,
        };
      }),
      lote: lote
        ? {
            id: lote.id,
            label: lote.nome,
          }
        : null,
      localId: contextPastoId || null,
      agendaItemId: sourceTaskId || null,
    };
  }, [
    contextAnimalId,
    contextPastoId,
    lotes,
    registrarContextRecords,
    selectedAnimais,
    selectedAnimaisDetalhes,
    selectedLoteForBiosecurity,
    sourceTaskId,
  ]);

  const contrapartes = useLiveQuery(
    () =>
      loadRegistrarContrapartesEffect({
        activeFarmId: activeFarmId ?? null,
      }),
    [activeFarmId],
  );

  // ---------------------------------------------------------------------------
  // Busca o último peso de cada animal selecionado (usado na seção comercial)
  // ---------------------------------------------------------------------------
  const animaisComPesoComercial = useLiveQuery(async () => {
    if (tipoManejo !== "comercial" || selectedAnimais.length === 0) {
      return [] as Array<{
        id: string;
        identificacao: string;
        nome: string | null;
        lastWeightKg: number | null;
        categoria: string;
        sexo: "M" | "F";
        dataNascimento: string | null;
      }>;
    }

    // Busca todos os eventos de pesagem dos animais selecionados
    const eventos = await db.event_eventos
      .where("animal_id")
      .anyOf(selectedAnimais)
      .toArray();

    const pesagemEventos = eventos.filter(
      (e) => !e.deleted_at && e.dominio === "pesagem",
    );

    if (pesagemEventos.length === 0) {
      // Retorna animais sem peso
      const animals = await db.state_animais
        .where("id")
        .anyOf(selectedAnimais)
        .toArray();
      return animals.map((a) => ({
        id: a.id,
        identificacao: a.identificacao,
        nome: a.nome,
        lastWeightKg: null,
        categoria:
          resolveAnimalClassificationSnapshot(a).display.categoriaZootecnica,
        sexo: a.sexo,
        dataNascimento: a.data_nascimento,
      }));
    }

    const eventoIds = pesagemEventos.map((e) => e.id);
    const pesagens = await db.event_eventos_pesagem
      .where("evento_id")
      .anyOf(eventoIds)
      .toArray();

    const pesoMap = new Map(pesagens.map((p) => [p.evento_id, p.peso_kg]));

    // Para cada animal, encontra o evento de pesagem mais recente
    const latestPesoByAnimal: Record<string, number> = {};
    const latestEventByAnimal: Record<string, (typeof pesagemEventos)[0]> = {};

    for (const evento of pesagemEventos) {
      const pesoKg = pesoMap.get(evento.id);
      if (pesoKg === undefined || pesoKg === null) continue;

      const animalId = evento.animal_id!;
      const current = latestEventByAnimal[animalId];
      if (
        !current ||
        new Date(evento.occurred_at) > new Date(current.occurred_at)
      ) {
        latestEventByAnimal[animalId] = evento;
        latestPesoByAnimal[animalId] = pesoKg;
      }
    }

    const animals = await db.state_animais
      .where("id")
      .anyOf(selectedAnimais)
      .toArray();

    return animals.map((a) => ({
      id: a.id,
      identificacao: a.identificacao,
      nome: a.nome,
      lastWeightKg: latestPesoByAnimal[a.id] ?? null,
      categoria:
        resolveAnimalClassificationSnapshot(a).display.categoriaZootecnica,
      sexo: a.sexo,
      dataNascimento: a.data_nascimento,
    }));
  }, [tipoManejo, selectedAnimais]);

  const financeTransactions = useLiveQuery(async () => {
    if (!activeFarmId) return [];
    return db.state_finance_transactions
      .where("fazenda_id")
      .equals(activeFarmId)
      .toArray();
  }, [activeFarmId]);
  const loadedAnimalIdentifications = useLiveQuery(async () => {
    if (!activeFarmId) return [];
    const rows = await db.state_animais
      .where("fazenda_id")
      .equals(activeFarmId)
      .toArray();
    return rows
      .filter((animal) => !animal.deleted_at)
      .map((animal) => animal.identificacao);
  }, [activeFarmId]);
  const existingAnimalIdentifications = useMemo(
    () => loadedAnimalIdentifications ?? [],
    [loadedAnimalIdentifications],
  );
  const currentLotActiveAnimalIds = useMemo(
    () =>
      (animaisNoLote ?? [])
        .filter((animal) => animal.status === "ativo" && !animal.deleted_at)
        .map((animal) => animal.id)
        .sort(),
    [animaisNoLote],
  );

  const comercialCalculationSummary = useMemo(() => {
    if (tipoManejo !== "comercial") return null;

    if (comercialData.operationType === "sociedade") {
      return {
        calculationStatus: "complete",
        issues: [],
        limitations: [],
        snapshot: {},
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;
    }

    const qty =
      comercialData.operationType === "compra"
        ? comercialData.newAnimals.length
        : selectedAnimais.length > 0 && comercialData.scope === "animal"
          ? selectedAnimais.length
          : parseInt(comercialData.quantidadeAnimais, 10) || 0;

    const peso =
      parseOptionalCommercialNumber(comercialData.commercialWeightTotal) ?? 0;
    const bruto = parseOptionalCommercialNumber(comercialData.valorBruto) ?? 0;
    const frete = parseOptionalCommercialNumber(comercialData.frete) ?? 0;
    const comissao = parseOptionalCommercialNumber(comercialData.comissao) ?? 0;
    const descontos =
      parseOptionalCommercialNumber(comercialData.descontos) ?? 0;
    const taxas =
      parseOptionalCommercialNumber(comercialData.taxasImpostos) ?? 0;
    const bonificacoes =
      parseOptionalCommercialNumber(comercialData.bonificacoes) ?? 0;

    const contraparte = contrapartes?.find(
      (c) => c.id === comercialData.contraparteId,
    );

    return calculateCommercialOperation({
      operationType: comercialData.operationType,
      scope: comercialData.scope,
      occurredAt: comercialData.occurredAt,
      quantidadeAnimais: qty > 0 ? qty : undefined,
      pesoVivoTotal:
        comercialData.commercialWeightTotal !== "" &&
        commercialWeightUnit === "kg" &&
        comercialData.arrobaBasis !== "carcass_weight"
          ? peso
          : undefined,
      valorBruto: comercialData.valorBruto !== "" ? bruto : undefined,
      frete: comercialData.frete !== "" ? frete : undefined,
      comissao: comercialData.comissao !== "" ? comissao : undefined,
      descontos: comercialData.descontos !== "" ? descontos : undefined,
      taxasImpostos: comercialData.taxasImpostos !== "" ? taxas : undefined,
      bonificacoes:
        comercialData.bonificacoes !== "" ? bonificacoes : undefined,
      contraparteId:
        comercialData.contraparteId !== "none"
          ? comercialData.contraparteId
          : undefined,
      contraparteNome: contraparte?.nome,
      financeTransactionId:
        comercialData.financeTransactionId !== "none"
          ? comercialData.financeTransactionId
          : undefined,
      animalIds:
        comercialData.operationType === "compra"
          ? comercialData.newAnimals.map((item) => item.localId)
          : comercialData.scope === "animal"
            ? selectedAnimais
            : comercialData.saleSnapshotIds,
      loteId:
        comercialData.operationType === "compra"
          ? comercialData.purchaseDestinationLotId || undefined
          : (selectedLoteIdNormalized ?? undefined),
    });
  }, [
    tipoManejo,
    comercialData,
    commercialWeightUnit,
    selectedAnimais,
    contrapartes,
    selectedLoteIdNormalized,
  ]);

  const comercialBlockingIssues = useMemo(() => {
    if (comercialData.simulationOnly)
      return [
        "Simulação não gera registro. Selecione uma operação para registrar um fato.",
      ];
    if (!comercialCalculationSummary) return [];
    const calculationIssues = comercialCalculationSummary.issues
      .filter((i) => i.severity === "blocking")
      .map((i) => i.message);
    if (comercialData.operationType === "sociedade") {
      return calculationIssues;
    }
    const formIssue = resolveCommercialFormIssue({
      operationType: comercialData.operationType,
      scope: comercialData.scope,
      quantity:
        comercialData.operationType === "compra"
          ? comercialData.newAnimals.length
          : comercialData.scope === "animal"
            ? selectedAnimais.length
            : comercialData.saleSnapshotIds.length,
      newAnimalsCount: comercialData.newAnimals.length,
      purchaseDestinationLotId: comercialData.purchaseDestinationLotId,
      selectedAnimalIds: selectedAnimais,
      targetLotId: selectedLoteIdNormalized,
      saleSnapshotIds: comercialData.saleSnapshotIds,
      currentLotActiveAnimalIds,
    });
    const pricingLineRefs =
      comercialData.operationType === "compra"
        ? comercialData.newAnimals.map((item) => item.localId)
        : comercialData.scope === "animal"
          ? selectedAnimais
          : comercialData.saleSnapshotIds;
    const pricingCalculations = pricingLineRefs.map((lineRef) => {
      const draft = comercialData.newAnimals.find(
        (item) => item.localId === lineRef,
      );
      return calculateCommercialPricingLine({
        pricingMode: comercialData.pricingMode,
        commercialWeight: {
          unit: commercialWeightUnit,
          amount:
            comercialData.operationType === "compra"
              ? draft?.commercialWeight
              : (comercialData.pesosPorAnimal[lineRef] ?? ""),
        },
        pricePerHead:
          comercialData.pricingMode === "per_head"
            ? comercialData.operationType === "compra"
              ? draft?.valorIndividual
              : (comercialData.valoresPorAnimal[lineRef] ?? "")
            : undefined,
        allocatedGrossValue:
          comercialData.pricingMode === "total_value"
            ? comercialData.operationType === "compra"
              ? draft?.valorIndividual
              : (comercialData.valoresPorAnimal[lineRef] ?? "")
            : undefined,
        pricePerArroba: comercialData.pricePerArroba,
        arrobaBasis: comercialData.arrobaBasis,
        carcassYieldPercent: comercialData.carcassYieldPercent,
      });
    });
    const pricingIssue = pricingCalculations.find((item) => item.issue)?.issue;
    const pricingGross = sumCommercialPricingValues(pricingCalculations);
    const grossMatches =
      pricingGross !== null &&
      comercialData.valorBruto !== "" &&
      Math.round(pricingGross.value * 100) ===
        Math.round(
          (parseOptionalCommercialNumber(comercialData.valorBruto) ?? -1) * 100,
        );
    return [
      ...(formIssue ? [formIssue] : []),
      ...(pricingIssue
        ? [pricingIssue]
        : !grossMatches
          ? ["O valor bruto deve corresponder à soma exata dos animais."]
          : []),
      ...calculationIssues,
    ];
  }, [
    comercialCalculationSummary,
    comercialData,
    currentLotActiveAnimalIds,
    commercialWeightUnit,
    selectedAnimais,
    selectedLoteIdNormalized,
  ]);

  const financeiroPackage = useRegistrarFinanceiroPackage({
    role,
    activeFarmId: activeFarmId ?? null,
    tipoManejo,
    selectedAnimalIds: selectedAnimais,
    farmWeightUnit: farmMeasurementConfig.weight_unit,
    parseUserWeight,
    lotes,
  });
  const {
    financeiroData,
    updateFinanceiroData,
    applyFinanceiroNaturezaQueryPrefill,
    showNovaContraparte,
    setShowNovaContraparte,
    isSavingContraparte,
    novaContraparte,
    setNovaContraparte,
    compraNovosAnimais,
    canManageContraparte,
    financeiroWeightStep,
    financeiroWeightUnitLabel,
    financialContext,
    handleCreateContraparte,
    updateCompraNovoAnimalField,
    updateCompraNovoAnimalPesoByIndex,
    financialSummary,
  } = financeiroPackage;
  const {
    financeiroTipo,
    isFinanceiroSociedade,
    financeiroQuantidadeAnimais,
    financeiroValorUnitario,
    financeiroValorTotalInformado,
    financeiroPesoLote,
    financeiroValorTotalCalculado,
  } = financialContext;

  const sanitarioPackage = useRegistrarSanitarioPackage({
    activeFarmId: activeFarmId ?? null,
    tipoManejo,
    sourceTaskId,
    financeiroNatureza: financeiroData.natureza,
    regulatorySurfaceConfig:
      (regulatorySurfaceSource?.config as unknown as Record<
        string,
        unknown
      > | null) ?? null,
    regulatoryReadModel,
    animaisNoLote: (animaisNoLote as Animal[] | undefined) ?? undefined,
    selectedAnimaisDetalhes,
  });
  const {
    sanitarioData,
    applySanitaryQuickAction,
    handleSanitarioTipoChange,
    handleSanitarioProdutoChange,
    applySanitaryQueryPrefill,
    selectedVeterinaryProduct,
    selectedVeterinaryProductId,
    selectedVeterinaryProductSelection,
    hasVeterinaryProducts,
    isVeterinaryProductsEmpty,
    veterinaryProductSuggestions,
    selectVeterinaryProduct,
    protocolos,
    protocoloId,
    setProtocoloId,
    protocoloItemId,
    setProtocoloItemId,
    protocoloItensEvaluated,
    selectedProtocoloItemEvaluation,
    selectedProtocolRestrictionsText,
    selectedProtocolPrimaryReason,
    allProtocolItemsIneligible,
    protocolEligibilityIssues,
    sanitatioProductMissing,
    resolveProtocolProductSelection,
    transitChecklist,
    setTransitChecklist,
    transitChecklistIssues,
    showsTransitChecklist,
    officialTransitChecklistEnabled,
    animalsBlockedBySanitaryAlert,
    sanitaryMovementBlockIssues,
    warnings: sanitaryRegistrationWarnings,
    movementComplianceGuards,
    nutritionComplianceGuards,
    complianceFlowIssues,
  } = sanitarioPackage;
  const {
    valorLabel: financeiroResumoValorLabel,
    precoLabel: financeiroResumoPrecoLabel,
    pesoLabel: financeiroResumoPesoLabel,
  } = financialSummary;
  const updateFinanceiroNatureza = useCallback(
    (natureza: "compra" | "venda") =>
      updateFinanceiroData("natureza", natureza),
    [updateFinanceiroData],
  );
  const {
    quickAction,
    quickActionConfig,
    quickActions,
    applyQuickAction,
    clearQuickAction,
    selectRegularAction,
  } = useRegistrarQuickActionPolicy({
    applySanitaryQuickAction,
    setTipoManejo,
    updateFinanceiroNatureza,
  });
  const hasExistingTarget =
    targetMode === "existing" &&
    (selectedAnimais.length > 0 || selectedLoteIdNormalized !== null);

  const contraparteSelecionadaNome =
    financeiroData.contraparteId !== "none"
      ? (contrapartes?.find((item) => item.id === financeiroData.contraparteId)
          ?.nome ?? "Contraparte selecionada")
      : "Sem contraparte";
  const showFinanceiroAnimaisGeradosResumo =
    tipoManejo === "financeiro" &&
    supportsDraftAnimalsInFinanceiroNatureza(financeiroData.natureza) &&
    selectedAnimais.length === 0 &&
    !isFinanceiroSociedade;
  const reproducaoResumoCriasGeradas = Math.max(
    1,
    reproducaoData.numeroCrias ?? reproducaoData.crias?.length ?? 1,
  );
  const reproducaoResumoReprodutorLabel = reproducaoData.machoId ? (
    <BullNameDisplay machoId={reproducaoData.machoId} />
  ) : null;
  const transitChecklistPurposeLabel = transitChecklist.purpose.replace(
    /_/g,
    " ",
  );
  const transitChecklistGtaLabel =
    transitChecklist.gtaNumber || "Numero nao informado (declaracao)";
  const confirmacaoManejoLabel =
    quickActionConfig?.label ??
    (tipoManejo === "ecc"
      ? "Escore de Condição Corporal (ECC)"
      : tipoManejo === "comercial"
        ? "Operação Comercial"
        : (tipoManejo ?? "-"));
  const showConfirmacaoAlvoLote = selectedAnimais.length === 0;
  const showConfirmacaoDestinoMovimentacao = tipoManejo === "movimentacao";
  const confirmacaoDestinoMovimentacaoLabel =
    lotes?.find((item) => item.id === movimentacaoData.toLoteId)?.nome ?? "-";
  const showConfirmacaoNutricaoAlimento = tipoManejo === "nutricao";
  const sanitaryInventoryAnimalCount =
    selectedAnimais.length > 0
      ? selectedAnimais.length
      : (animaisNoLote?.length ?? 0);
  const actionSectionState = useRegistrarActionSectionState({
    activeFarmId: activeFarmId ?? null,
    selectedAnimais,
    selectedAnimaisDetalhesCount: selectedAnimaisDetalhes.length,
    selectedLoteIdNormalized,
    lotes,
    farmWeightUnit: farmMeasurementConfig.weight_unit,
    animaisNoLote,
    sanitarioSection: {
      selectedAnimaisDetalhesCount: selectedAnimaisDetalhes.length,
      sanitarioTipo: sanitarioData.tipo,
      onSanitarioTipoChange: handleSanitarioTipoChange,
      produto: sanitarioData.produto,
      onProdutoChange: handleSanitarioProdutoChange,
      sanitatioProductMissing: sanitatioProductMissing,
      selectedVeterinaryProduct,
      hasVeterinaryProducts,
      isVeterinaryProductsEmpty,
      veterinaryProductSuggestions,
      selectedVeterinaryProductId,
      onSelectVeterinaryProduct: selectVeterinaryProduct,
      protocoloId,
      setProtocoloId: setProtocoloId,
      protocolos: protocolos ?? [],
      protocoloItemId,
      setProtocoloItemId: setProtocoloItemId,
      protocoloItensEvaluated,
      selectedProtocolRestrictionsText,
      selectedProtocolPrimaryReason,
      selectedProtocolCompatibleWithAll:
        selectedProtocoloItemEvaluation?.eligibility.compatibleWithAll ?? null,
      allProtocolItemsIneligible,
      clinicalCases: clinicalCaseOptions,
      selectedClinicalCaseId: sanitarioCasoId,
      onClinicalCaseChange: (value) => {
        setSanitarioCasoId(value);
        if (value) setAbrirCasoClinico(false);
      },
      createClinicalCase: abrirCasoClinico,
      onCreateClinicalCaseChange: (value) => {
        setAbrirCasoClinico(value);
        if (value) setSanitarioCasoId("");
      },
      biosecurityContext,
      onRegisterBiosecurityOccurrence: async (occurrence) => {
        if (!activeFarmId) {
          showError("Selecione uma fazenda antes de registrar.");
          return;
        }

        setIsRegisteringBiosecurityOccurrence(true);
        try {
          const eventInput = buildBiosecurityOccurrenceEventInput({
            fazendaId: activeFarmId,
            occurredAt: new Date().toISOString(),
            occurrence,
          });
          const built = buildEventGesture(eventInput);
          await runRegistrarFinalizeGestureEffect({
            fazendaId: activeFarmId,
            ops: built.ops,
          });
          showSuccess("Ocorrência registrada.");
        } catch (error) {
          console.error(error);
          showError("Não foi possível registrar a ocorrência.");
          throw error;
        } finally {
          setIsRegisteringBiosecurityOccurrence(false);
        }
      },
      isRegisteringBiosecurityOccurrence,
    },
    transitChecklistState: {
      transitChecklistSection: transitChecklist,
      onTransitChecklistChange: setTransitChecklist,
      officialTransitChecklistEnabled,
      transitChecklistIssues,
      showsTransitChecklist,
      blockedAnimals: animalsBlockedBySanitaryAlert,
      movementComplianceGuards,
      nutritionComplianceGuards,
    },
    pesagemSection: {
      invalidAnimalIds: pesagemAnimaisInvalidos,
      pesagemData,
      setPesagemData,
    },
    movimentacaoSection: {
      movimentacaoData,
      setMovimentacaoData,
      movimentacaoSemDestino,
      movimentacaoDestinoIgualOrigem,
    },
    nutricaoSection: {
      nutricaoData,
      setNutricaoData,
      nutricaoAlimentoMissing,
      nutricaoQuantidadeInvalida,
    },
    financeiroSection: {
      financeiroData,
      updateFinanceiroData,
      financeiroValorTotalCalculado,
      isFinanceiroSociedade,
      contrapartes,
      canManageContraparte,
      showNovaContraparte,
      setShowNovaContraparte,
      novaContraparte,
      setNovaContraparte,
      handleCreateContraparte,
      isSavingContraparte,
      compraNovosAnimais,
      updateCompraNovoAnimalField,
      updateCompraNovoAnimalPesoByIndex,
      financeiroWeightStep,
      financeiroWeightUnitLabel,
      onNavigateContrapartes: () => navigate("/contrapartes"),
    },
    reproducaoSection: {
      partoRequiresSingleMatrix,
      reproducaoData,
      setReproducaoData,
    },
    eccSection: {
      invalidAnimalIds: eccAnimaisInvalidos,
      eccData,
      eccObservacoes,
      onEccChange: (animalId, value) =>
        setEccData((prev) => ({ ...prev, [animalId]: value })),
      onObservacoesChange: (animalId, value) =>
        setEccObservacoes((prev) => ({ ...prev, [animalId]: value })),
    },
  });

  const baseActionStepIssues = useMemo(
    () =>
      buildBaseActionStepIssues({
        tipoManejo,
        sanitatioProductMissing,
        pesagemAnimaisInvalidosCount: pesagemAnimaisInvalidos.length,
        movimentacaoSemDestino,
        movimentacaoDestinoIgualOrigem,
        nutricaoAlimentoMissing,
        nutricaoQuantidadeInvalida,
        isFinanceiroSociedade,
        financeiroContraparteId: financeiroData.contraparteId,
        partoRequiresSingleMatrix,
        eccAnimaisInvalidosCount: eccAnimaisInvalidos.length,
        isSingleAnimal,
        hasAtLeastOneValidEcc,
      }),
    [
      financeiroData.contraparteId,
      isFinanceiroSociedade,
      movimentacaoDestinoIgualOrigem,
      movimentacaoSemDestino,
      nutricaoAlimentoMissing,
      nutricaoQuantidadeInvalida,
      partoRequiresSingleMatrix,
      pesagemAnimaisInvalidos.length,
      sanitatioProductMissing,
      tipoManejo,
      eccAnimaisInvalidos.length,
      isSingleAnimal,
      hasAtLeastOneValidEcc,
    ],
  );
  const inventoryActionStepIssues = useMemo(
    () =>
      buildInventoryActionStepIssues({
        tipoManejo,
        gerarBaixaEstoque,
        selectedInsumoId,
        selectedLoteId: selectedInsumoLoteId,
        quantidadeConsumida,
      }),
    [
      gerarBaixaEstoque,
      quantidadeConsumida,
      selectedInsumoId,
      selectedInsumoLoteId,
      tipoManejo,
    ],
  );
  const actionStepIssues = useMemo(
    () =>
      composeRegistrarActionStepIssues({
        registrationMode: "executed_fact",
        baseIssues:
          tipoManejo === "comercial"
            ? [...baseActionStepIssues, ...comercialBlockingIssues]
            : baseActionStepIssues,
        inventoryIssues: inventoryActionStepIssues,
        protocolEligibilityIssues,
        sanitaryMovementBlockIssues,
        complianceFlowIssues,
        transitChecklistIssues,
      }),
    [
      baseActionStepIssues,
      comercialBlockingIssues,
      complianceFlowIssues,
      inventoryActionStepIssues,
      protocolEligibilityIssues,
      sanitaryMovementBlockIssues,
      transitChecklistIssues,
      tipoManejo,
    ],
  );
  const canAdvanceToConfirm = actionStepIssues.length === 0;

  useEffect(() => {
    if (tipoManejo !== "sanitario") {
      setSanitarioCasoId("");
      setAbrirCasoClinico(false);
      return;
    }

    if (
      sanitarioCasoId &&
      activeClinicalCases !== undefined &&
      !clinicalCaseOptions.some((item) => item.id === sanitarioCasoId)
    ) {
      setSanitarioCasoId("");
    }
  }, [activeClinicalCases, clinicalCaseOptions, sanitarioCasoId, tipoManejo]);

  const {
    step,
    advanceFromSelect,
    goToSelectAnimals,
    goToChooseAction,
    goToConfirm,
  } = useRegistrarStepFlow({
    targetMode,
    hasExistingTarget,
    hasTipoManejo: tipoManejo !== null,
    canAdvanceToConfirm,
  });

  const appliedContextQuery = useRef<string | null>(null);
  const contextQuery = searchParams.toString();

  useEffect(() => {
    // A URL preenche a entrada; alterações do formulário não reaplicam contexto.
    if (appliedContextQuery.current === contextQuery) return;
    appliedContextQuery.current = contextQuery;

    const parsedQuery = parseRegistrarQueryState({
      searchParams,
      isQuickActionKey,
      isReproTipoEnum,
    });

    if (parsedQuery.sourceTaskId && parsedQuery.sourceTaskId !== sourceTaskId) {
      setSourceTaskId(parsedQuery.sourceTaskId);
    }
    if (parsedQuery.loteId && parsedQuery.loteId !== selectedLoteId) {
      setSelectedLoteId(parsedQuery.loteId);
      setTargetMode("existing");
    }
    if (parsedQuery.loteId !== contextLoteId) {
      setContextLoteId(parsedQuery.loteId ?? "");
    }
    if (parsedQuery.pastoId !== contextPastoId) {
      setContextPastoId(parsedQuery.pastoId ?? "");
    }
    if (parsedQuery.animalId) {
      setTargetMode("existing");
      setSelectedAnimais((prev) =>
        prev.length === 1 && prev[0] === parsedQuery.animalId
          ? prev
          : [parsedQuery.animalId],
      );
    }
    if (parsedQuery.animalId !== contextAnimalId) {
      setContextAnimalId(parsedQuery.animalId ?? "");
    }
    if (parsedQuery.quickAction) {
      applyQuickAction(parsedQuery.quickAction);
    }
    if (
      parsedQuery.quickAction === "compra" ||
      parsedQuery.quickAction === "venda"
    ) {
      setComercialData((prev) => ({
        ...prev,
        operationType: parsedQuery.quickAction as "compra" | "venda",
        scope: parsedQuery.animalId ? "animal" : prev.scope,
      }));
      if (!parsedQuery.animalId && !parsedQuery.loteId) {
        setTargetMode(
          parsedQuery.quickAction === "compra" ? "none" : "existing",
        );
      }
    }
    if (
      parsedQuery.domain &&
      [
        "sanitario",
        "pesagem",
        "movimentacao",
        "nutricao",
        "financeiro",
        "comercial",
      ].includes(parsedQuery.domain) &&
      parsedQuery.domain !== tipoManejo
    ) {
      setTipoManejo(parsedQuery.domain);
    }
    applySanitaryQueryPrefill(parsedQuery.sanitaryPrefill);
    const nextClinicalProtocolRef = {
      protocolId: parsedQuery.sanitaryPrefill.clinicalProtocolId,
      itemId: parsedQuery.sanitaryPrefill.clinicalProtocolItemId,
    };
    setClinicalProtocolRef((prev) =>
      prev.protocolId === nextClinicalProtocolRef.protocolId &&
      prev.itemId === nextClinicalProtocolRef.itemId
        ? prev
        : nextClinicalProtocolRef,
    );
    if (parsedQuery.sanitaryPrefill.sanitarioCasoId) {
      setSanitarioCasoId(parsedQuery.sanitaryPrefill.sanitarioCasoId);
      setAbrirCasoClinico(false);
    } else if (parsedQuery.sanitaryPrefill.abrirCasoClinico) {
      setAbrirCasoClinico(true);
      setSanitarioCasoId("");
    }
    applyFinanceiroNaturezaQueryPrefill(parsedQuery.natureza);
    if (parsedQuery.domain === "reproducao") {
      setTipoManejo("reproducao");
      clearQuickAction();
      if (parsedQuery.reproTipo) {
        setReproducaoData((prev) => ({
          ...prev,
          tipo: parsedQuery.reproTipo,
          episodeEventoId: null,
          episodeLinkMethod: undefined,
        }));
      }
    }
    if (parsedQuery.shouldOpenChooseActionStep) {
      goToChooseAction();
    }
  }, [
    contextQuery,
    searchParams,
    applyQuickAction,
    applyFinanceiroNaturezaQueryPrefill,
    applySanitaryQueryPrefill,
    clearQuickAction,
    goToChooseAction,
    setReproducaoData,
    setContextAnimalId,
    setContextLoteId,
    setContextPastoId,
    setSelectedAnimais,
    setSelectedLoteId,
    setSourceTaskId,
    setTipoManejo,
    setSanitarioCasoId,
    setAbrirCasoClinico,
    sourceTaskId,
    selectedLoteId,
    contextLoteId,
    contextPastoId,
    contextAnimalId,
    tipoManejo,
  ]);

  // UX Improvement: Auto-select bull if present in the selected lote
  useEffect(() => {
    const autoSelectBull = async () => {
      const selectedBull = await loadRegistrarSingleActiveBullInLoteEffect({
        tipoManejo,
        selectedLoteId,
        semLoteOption: SEM_LOTE_OPTION,
        selectedBullId: reproducaoData.machoId,
      });
      if (!selectedBull) return;

      setReproducaoData((prev) => ({ ...prev, machoId: selectedBull.id }));
      showSuccess(
        `Reprodutor ${selectedBull.identificacao} selecionado automaticamente.`,
      );
    };

    autoSelectBull();
  }, [tipoManejo, selectedLoteId, reproducaoData.machoId, setReproducaoData]);

  const finalizeController = useMemo(
    () =>
      createRegistrarFinalizeController({
        shared: {
          resolveTargetAnimalIds: resolveRegistrarTargetAnimalIds,
          resolveDistinctAnimalIds: resolveRegistrarDistinctAnimalIds,
          loadAnimalsMap: loadRegistrarAnimalsMap,
        },
        sanitary: {
          loadSanitaryFinalizeContext: loadRegistrarSanitaryFinalizeContext,
        },
        tracks: {
          isFinancialFlow: isRegistrarFinancialFlow,
          resolveFinancialFinalizePlan: resolveRegistrarFinancialFinalizePlan,
          resolveNonFinancialFinalizePlan:
            resolveRegistrarNonFinancialFinalizePlan,
        },
        commit: {
          buildAgendaCompletionOp: buildRegistrarAgendaCompletionOp,
          resolveFinalizeOpsIssue: resolveRegistrarFinalizeOpsIssue,
          runFinalizeGesture: runRegistrarFinalizeGestureEffect,
        },
        feedback: {
          buildFinalizeSuccessMessage: buildRegistrarFinalizeSuccessMessage,
          buildPostFinalizeNavigationPath:
            buildRegistrarPostFinalizeNavigationPath,
          resolveFinalizeCatchIssue: resolveRegistrarFinalizeCatchIssue,
          showSuccess,
          showError,
          navigate,
        },
      }),
    [navigate],
  );

  const handleBackFromStep1 = useCallback(() => {
    if (sourceTaskId) {
      navigate("/agenda");
    } else {
      if (window.history.state && window.history.length > 1) {
        navigate(-1);
      } else {
        navigate("/home");
      }
    }
  }, [navigate, sourceTaskId]);

  const handleFinalize = useCallback(async () => {
    if (isFinalizing) return;
    if (tipoManejo === "comercial" && comercialData.simulationOnly) {
      showError("Simulação não gera registro patrimonial.");
      return;
    }

    // Guard: block finalize if there are unresolved commercial blocking issues
    if (tipoManejo === "comercial" && comercialBlockingIssues.length > 0) {
      showError(comercialBlockingIssues[0]);
      return;
    }

    setIsFinalizing(true);
    try {
      await finalizeController({
        context: {
          tipoManejo,
          activeFarmId: activeFarmId ?? null,
          fallbackFarmId: lotes?.[0]?.fazenda_id ?? null,
          sourceTaskId,
          farmLifecycleConfig,
          parseUserWeight,
        },
        selection: {
          selectedAnimais,
          selectedLoteId,
          selectedLoteIdNormalized,
          partoRequiresSingleMatrix,
        },
        finance: {
          isFinanceiroSociedade,
          data: {
            natureza: financeiroData.natureza,
            modoPeso: financeiroData.modoPeso,
            modoPreco: financeiroData.modoPreco,
            contraparteId: financeiroData.contraparteId,
            valorTotal: financeiroData.valorTotal,
          },
          summary: {
            tipo: financeiroTipo,
            valorTotalCalculado: financeiroValorTotalCalculado,
            valorTotalInformado: financeiroValorTotalInformado,
            valorUnitario: financeiroValorUnitario,
            pesoLote: financeiroPesoLote,
            quantidadeAnimais: financeiroQuantidadeAnimais,
          },
          compraNovosAnimais,
        },
        sanitary: {
          protocoloItemId,
          data: {
            tipo: sanitarioData.tipo,
            produto: sanitarioData.produto,
          },
          caseLink: {
            selectedCaseId: sanitarioCasoId || null,
            createClinicalCase: abrirCasoClinico,
          },
          clinicalProtocolRef,
          selectedVeterinaryProductSelection,
          resolveProtocolProductSelection,
          transit: {
            showsTransitChecklist,
            transitChecklist,
            officialTransitChecklistEnabled,
            transitChecklistIssues,
          },
          complianceFlowIssues,
        },
        operationData: {
          pesagemData,
          eccData,
          eccObservacoes,
          movimentacaoData,
          nutricaoData,
          reproducaoData,
        },
        comercial:
          tipoManejo === "comercial"
            ? {
                simulationOnly: comercialData.simulationOnly,
                operationType: comercialData.operationType,
                scope: comercialData.scope,
                occurredAt: comercialData.occurredAt,
                quantidadeAnimais:
                  comercialData.operationType === "compra"
                    ? comercialData.newAnimals.length
                    : comercialData.scope === "animal" &&
                        selectedAnimais.length > 0
                      ? selectedAnimais.length
                      : comercialData.saleSnapshotIds.length,
                pesoVivoTotal:
                  comercialData.commercialWeightTotal !== "" &&
                  commercialWeightUnit === "kg" &&
                  comercialData.arrobaBasis !== "carcass_weight"
                    ? parseFloat(comercialData.commercialWeightTotal)
                    : null,
                valorBruto:
                  comercialData.valorBruto !== ""
                    ? parseFloat(comercialData.valorBruto)
                    : null,
                frete:
                  comercialData.frete !== ""
                    ? parseFloat(comercialData.frete)
                    : null,
                comissao:
                  comercialData.comissao !== ""
                    ? parseFloat(comercialData.comissao)
                    : null,
                descontos:
                  comercialData.descontos !== ""
                    ? parseFloat(comercialData.descontos)
                    : null,
                taxasImpostos:
                  comercialData.taxasImpostos !== ""
                    ? parseFloat(comercialData.taxasImpostos)
                    : null,
                bonificacoes:
                  comercialData.bonificacoes !== ""
                    ? parseFloat(comercialData.bonificacoes)
                    : null,
                contraparteId:
                  comercialData.contraparteId !== "none"
                    ? comercialData.contraparteId
                    : null,
                contraparteNome:
                  comercialData.contraparteId !== "none"
                    ? contrapartes?.find(
                        (c) => c.id === comercialData.contraparteId,
                      )?.nome || null
                    : null,
                animalIds:
                  comercialData.operationType === "compra"
                    ? []
                    : comercialData.scope === "animal"
                      ? selectedAnimais
                      : comercialData.saleSnapshotIds,
                loteId:
                  comercialData.operationType === "compra"
                    ? comercialData.purchaseDestinationLotId || null
                    : selectedLoteIdNormalized !== null &&
                        selectedLoteIdNormalized !== SEM_LOTE_OPTION
                      ? selectedLoteIdNormalized
                      : null,
                financeTransactionId:
                  comercialData.financeTransactionId !== "none"
                    ? comercialData.financeTransactionId
                    : null,
                observacoes: comercialData.observacoes || null,
                newAnimals:
                  comercialData.operationType === "compra"
                    ? comercialData.newAnimals
                    : [],
                existingIdentifications: existingAnimalIdentifications,
                currentLotAnimalIds:
                  comercialData.scope === "lote" &&
                  comercialData.operationType === "venda"
                    ? currentLotActiveAnimalIds
                    : undefined,
                pricing: {
                  pricingMode: comercialData.pricingMode,
                  weightUnit: commercialWeightUnit,
                  pricePerArroba:
                    comercialData.pricePerArroba !== ""
                      ? parseOptionalCommercialNumber(
                          comercialData.pricePerArroba,
                        )
                      : null,
                  arrobaBasis:
                    commercialWeightUnit === "kg"
                      ? comercialData.arrobaBasis
                      : null,
                  carcassYieldPercent:
                    commercialWeightUnit === "kg" &&
                    comercialData.carcassYieldPercent !== ""
                      ? parseOptionalCommercialNumber(
                          comercialData.carcassYieldPercent,
                        )
                      : null,
                  lines: Object.fromEntries(
                    (comercialData.operationType === "compra"
                      ? comercialData.newAnimals.map((item) => ({
                          lineRef: item.localId,
                          pricePerHead: item.valorIndividual,
                          commercialWeight: item.commercialWeight,
                        }))
                      : (comercialData.scope === "animal"
                          ? selectedAnimais
                          : comercialData.saleSnapshotIds
                        ).map((animalId) => ({
                          lineRef: animalId,
                          pricePerHead: parseOptionalCommercialNumber(
                            comercialData.valoresPorAnimal[animalId] ?? "",
                          ),
                          commercialWeight: parseOptionalCommercialNumber(
                            comercialData.pesosPorAnimal[animalId] ?? "",
                          ),
                        }))
                    ).map((line) => [
                      line.lineRef,
                      {
                        pricePerHead:
                          comercialData.pricingMode === "per_head"
                            ? line.pricePerHead
                            : null,
                        commercialWeight: {
                          unit: commercialWeightUnit,
                          amount: line.commercialWeight,
                        },
                      },
                    ]),
                  ),
                },
              }
            : undefined,
        inventory: {
          sanitary:
            tipoManejo === "sanitario"
              ? {
                  insumoId: selectedInsumoId || null,
                  insumoLoteId: selectedInsumoLoteId || null,
                  insumoRef,
                  loteRef,
                  dose: parseFloat(doseSanitaria.replace(",", ".")) || null,
                  doseUnidade:
                    loteRef?.unidade_base || doseUnidadeSanitaria || null,
                  quantidadeConsumida:
                    parseFloat(quantidadeConsumida.replace(",", ".")) || null,
                  quantidadeUnidade:
                    loteRef?.unidade_base || doseUnidadeSanitaria || null,
                  viaAplicacao: viaAplicacaoSanitaria || null,
                  custoUnitarioSnapshot: loteRef?.custo_unitario ?? null,
                  responsavelNome: user?.email ?? null,
                  responsavelTipo: user ? "usuario" : null,
                  gerarBaixaEstoque,
                }
              : null,
          nutricao:
            tipoManejo === "nutricao"
              ? {
                  insumoId: selectedInsumoId || null,
                  insumoLoteId: selectedInsumoLoteId || null,
                  insumoRef,
                  loteRef,
                  quantidadeConsumida:
                    parseFloat(quantidadeConsumida.replace(",", ".")) || null,
                  quantidadeUnidade: loteRef?.unidade_base || null,
                  custoUnitarioSnapshot: loteRef?.custo_unitario ?? null,
                  gerarBaixaEstoque,
                }
              : null,
        },
      });
    } finally {
      setIsFinalizing(false);
    }
  }, [
    activeFarmId,
    abrirCasoClinico,
    clinicalProtocolRef,
    compraNovosAnimais,
    commercialWeightUnit,
    complianceFlowIssues,
    farmLifecycleConfig,
    financeiroData.contraparteId,
    financeiroData.modoPeso,
    financeiroData.modoPreco,
    financeiroData.natureza,
    financeiroData.valorTotal,
    financeiroPesoLote,
    financeiroQuantidadeAnimais,
    financeiroTipo,
    financeiroValorTotalCalculado,
    financeiroValorTotalInformado,
    financeiroValorUnitario,
    finalizeController,
    isFinanceiroSociedade,
    lotes,
    movimentacaoData,
    nutricaoData,
    officialTransitChecklistEnabled,
    parseUserWeight,
    partoRequiresSingleMatrix,
    pesagemData,
    eccData,
    eccObservacoes,
    protocoloItemId,
    reproducaoData,
    resolveProtocolProductSelection,
    sanitarioData.produto,
    sanitarioData.tipo,
    sanitarioCasoId,
    selectedAnimais,
    selectedLoteId,
    selectedLoteIdNormalized,
    selectedVeterinaryProductSelection,
    showsTransitChecklist,
    sourceTaskId,
    tipoManejo,
    transitChecklist,
    transitChecklistIssues,
    user,
    viaAplicacaoSanitaria,
    isFinalizing,
    gerarBaixaEstoque,
    selectedInsumoId,
    selectedInsumoLoteId,
    quantidadeConsumida,
    doseSanitaria,
    doseUnidadeSanitaria,
    insumoRef,
    loteRef,
    comercialData,
    comercialBlockingIssues,
    contrapartes,
    currentLotActiveAnimalIds,
    existingAnimalIdentifications,
  ]);

  if (!activeFarmId) {
    return (
      <PageContainer width="narrow" className="space-y-6">
        <PageHeader
          variant="plain"
          eyebrow="Fluxo operacional"
          title="Registrar execução"
          description="Selecione uma fazenda para iniciar um registro."
          actions={
            <Button size="sm" onClick={() => navigate("/select-fazenda")}>
              Selecionar fazenda
            </Button>
          }
        />
        <EmptyState
          icon={MapPin}
          title="Fazenda não selecionada"
          description="Sem fazenda ativa, o registro não pode ser iniciado."
          action={{
            label: "Selecionar fazenda",
            onClick: () => navigate("/select-fazenda"),
          }}
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer
      width="narrow"
      className="min-w-0 space-y-5 pb-12 sm:space-y-6"
    >
      <PageHeader
        variant="plain"
        eyebrow="Fluxo operacional"
        title="Registrar manejo"
        description="Defina os alvos, escolha o manejo e revise os dados antes de salvar."
        meta={
          <>
            <StatusBadge tone="info">
              Etapa {step}/3: {STEP_LABEL[step]}
            </StatusBadge>
            {sourceTaskId ? (
              <StatusBadge tone="neutral">Origem: Agenda</StatusBadge>
            ) : null}
            {quickActionConfig ? (
              <StatusBadge tone="neutral">
                {quickActionConfig.label}
              </StatusBadge>
            ) : null}
            {selectedLoteLabel !== "-" ? (
              <StatusBadge tone="neutral">{selectedLoteLabel}</StatusBadge>
            ) : null}
            {selectedAnimais.length > 0 ? (
              <StatusBadge tone="neutral">
                {selectedAnimais.length} animal(is) selecionado(s)
              </StatusBadge>
            ) : null}
            {hasRegistrarDisplayContext ? (
              <StatusBadge tone="neutral">Contexto recebido</StatusBadge>
            ) : null}
          </>
        }
      />

      <RegistrarContextSummary
        hasRegistrarDisplayContext={hasRegistrarDisplayContext}
        registrarContextRecords={registrarContextRecords}
        registrarDisplayContext={registrarDisplayContext}
        showTechDetails={showTechDetails}
        setShowTechDetails={setShowTechDetails}
      />

      <RegistrarStepIndicator
        step={step}
        registrationSteps={REGISTRATION_STEPS}
        stepLabels={STEP_LABEL}
      />

      {step === RegistrationStep.SELECT_ANIMALS && (
        <RegistrarSelectTargetStep
          targetMode={targetMode}
          onTargetModeChange={(mode) => {
            setTargetMode(mode);
            if (mode === "none") {
              setSelectedLoteId("");
              clearSelectedAnimais();
            }
          }}
          selectedLoteId={selectedLoteId}
          onSelectedLoteIdChange={onSelectedLoteIdChange}
          semLoteOption={SEM_LOTE_OPTION}
          lotes={lotes ?? []}
          selectedAnimaisCount={selectedAnimais.length}
          selectedVisibleCount={selectedVisibleCount}
          filteredAnimaisNoLote={filteredAnimaisNoLote}
          visibleAnimalIds={visibleAnimalIds}
          selectedAnimais={selectedAnimais}
          animalSearch={animalSearch}
          onAnimalSearchChange={setAnimalSearch}
          onSelectVisible={onSelectVisibleAnimais}
          onClearSelection={clearSelectedAnimais}
          onToggleAnimalSelection={onToggleAnimalSelection}
          animaisNoLoteCount={animaisNoLote?.length ?? 0}
          isLoadingAnimals={animaisNoLote === undefined}
          onNext={advanceFromSelect}
          onBack={handleBackFromStep1}
        />
      )}

      {step === RegistrationStep.CHOOSE_ACTION && (
        <Card className="border-border/70 shadow-sm md:[&_button]:scroll-mb-48 md:[&_input]:scroll-mb-48 md:[&_select]:scroll-mb-48 md:[&_textarea]:scroll-mb-48">
          <CardHeader className="border-b border-border/60 px-4 py-4 sm:px-5">
            <p className="app-kicker">Etapa 2 · Manejo</p>
            <CardTitle className="text-lg">
              Escolha e preencha o manejo
            </CardTitle>
            <CardDescription>
              Selecione uma operação e informe os dados. Você poderá revisá-los
              antes de registrar.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5 p-4 sm:p-5">
            <div>
              <RegistrarManejoActionsGrid
                tipoManejo={tipoManejo}
                selectedAnimaisCount={selectedAnimais.length}
                hasExistingTarget={hasExistingTarget}
                onSelectAction={selectRegularAction}
              />
            </div>

            {selectedAnimais.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Sem animais selecionados: escolha Negócios Patrimoniais. Os
                demais manejos exigem animais; volte para ajustar a seleção.
              </p>
            )}

            {tipoManejo === "sanitario" && (
              <>
                <RegistrarSanitarioSection
                  {...actionSectionState.sanitarioSectionProps}
                />
                <RegistrarInventorySection
                  activeFarmId={activeFarmId ?? ""}
                  tipoManejo="sanitario"
                  selectedAnimalCount={sanitaryInventoryAnimalCount}
                  sanitarioTipo={sanitarioData.tipo}
                  gerarBaixaEstoque={gerarBaixaEstoque}
                  onGerarBaixaEstoqueChange={setGerarBaixaEstoque}
                  selectedInsumoId={selectedInsumoId}
                  onSelectedInsumoIdChange={setSelectedInsumoId}
                  selectedLoteId={selectedInsumoLoteId}
                  onSelectedLoteIdChange={setSelectedInsumoLoteId}
                  quantidadeConsumida={quantidadeConsumida}
                  onQuantidadeConsumidaChange={setQuantidadeConsumida}
                  doseSanitaria={doseSanitaria}
                  onDoseSanitariaChange={setDoseSanitaria}
                  doseUnidadeSanitaria={doseUnidadeSanitaria}
                  onDoseUnidadeSanitariaChange={setDoseUnidadeSanitaria}
                  viaAplicacaoSanitaria={viaAplicacaoSanitaria}
                  onViaAplicacaoSanitariaChange={setViaAplicacaoSanitaria}
                  onInsumoRefChange={setInsumoRef}
                  onLoteRefChange={setLoteRef}
                />
              </>
            )}

            {tipoManejo === "pesagem" && (
              <RegistrarPesagemSection
                {...actionSectionState.pesagemSectionProps}
              />
            )}

            {tipoManejo === "movimentacao" && (
              <RegistrarMovimentacaoSection
                {...actionSectionState.movimentacaoSectionProps}
              />
            )}

            {tipoManejo === "nutricao" && (
              <>
                <RegistrarNutricaoSection
                  {...actionSectionState.nutricaoSectionProps}
                />
                <RegistrarInventorySection
                  activeFarmId={activeFarmId ?? ""}
                  tipoManejo="nutricao"
                  selectedAnimalCount={selectedAnimais.length}
                  gerarBaixaEstoque={gerarBaixaEstoque}
                  onGerarBaixaEstoqueChange={setGerarBaixaEstoque}
                  selectedInsumoId={selectedInsumoId}
                  onSelectedInsumoIdChange={setSelectedInsumoId}
                  selectedLoteId={selectedInsumoLoteId}
                  onSelectedLoteIdChange={setSelectedInsumoLoteId}
                  quantidadeConsumida={quantidadeConsumida}
                  onQuantidadeConsumidaChange={setQuantidadeConsumida}
                  onInsumoRefChange={setInsumoRef}
                  onLoteRefChange={setLoteRef}
                  quantidadeExternaKg={nutricaoData.quantidadeKg}
                />
              </>
            )}

            {tipoManejo === "financeiro" && (
              <RegistrarFinanceiroSection
                {...actionSectionState.financeiroSectionProps}
              />
            )}

            {tipoManejo === "comercial" && (
              <RegistrarComercialSection
                fazendaId={activeFarmId}
                comercialData={comercialData}
                updateComercialData={(field, val) =>
                  setComercialData((prev) => ({ ...prev, [field]: val }))
                }
                selectedAnimalIds={selectedAnimais}
                animaisComPeso={animaisComPesoComercial ?? []}
                contrapartes={contrapartes}
                canManageContraparte={canManageContraparte}
                showNovaContraparte={showNovaContraparte}
                onToggleNovaContraparte={() =>
                  setShowNovaContraparte((p) => !p)
                }
                novaContraparte={novaContraparte}
                onNovaContraparteFieldChange={(field, val) =>
                  setNovaContraparte((prev) => ({ ...prev, [field]: val }))
                }
                onCreateContraparte={handleCreateContraparte}
                isSavingContraparte={isSavingContraparte}
                onNavigateContrapartes={() => navigate("/contrapartes")}
                financeTransactions={financeTransactions}
                currentLotActiveAnimalIds={currentLotActiveAnimalIds}
                targetMode={targetMode}
                targetLotId={selectedLoteIdNormalized}
                lotes={lotes ?? []}
              />
            )}

            {tipoManejo === "reproducao" && (
              <RegistrarReproducaoSection
                {...actionSectionState.reproducaoSectionProps}
              />
            )}

            {tipoManejo === "ecc" && (
              <RegistrarEccSection {...actionSectionState.eccSectionProps} />
            )}

            <RegistrarStickyActionBar
              step={step}
              isFinalizing={isFinalizing}
              canAdvanceToConfirm={canAdvanceToConfirm}
              tipoManejo={tipoManejo}
              sourceTaskId={sourceTaskId}
              actionStepIssues={actionStepIssues}
              advisoryWarnings={sanitaryRegistrationWarnings}
              onBack={goToSelectAnimals}
              onNext={goToConfirm}
              onFinalize={handleFinalize}
            />
          </CardContent>
        </Card>
      )}

      {step === RegistrationStep.CONFIRM && (
        <Card className="border-border/70 shadow-sm">
          <CardHeader className="border-b border-border/60 px-4 py-4 sm:px-5">
            <p className="app-kicker">Etapa 3 · Revisão</p>
            <CardTitle className="text-lg">
              Confira antes de registrar
            </CardTitle>
            <CardDescription>
              Revise a operação e os alvos. Use Voltar para corrigir os dados.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5 p-4 sm:p-5">
            <div className="min-w-0 space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-3 sm:p-4">
              <ConfirmacaoResumoBase
                manejoLabel={confirmacaoManejoLabel}
                animaisCount={selectedAnimais.length}
                showAlvoLote={
                  showConfirmacaoAlvoLote || selectedLoteLabel !== "-"
                }
                alvoLoteLabel={selectedLoteLabel}
                showDestinoMovimentacao={showConfirmacaoDestinoMovimentacao}
                destinoMovimentacaoLabel={confirmacaoDestinoMovimentacaoLabel}
                showNutricaoAlimento={showConfirmacaoNutricaoAlimento}
                nutricaoAlimentoLabel={nutricaoData.alimentoNome}
              />
              {tipoManejo === "pesagem" && (
                <PesagemResumoConfirmacao
                  selectedAnimalIds={selectedAnimais}
                  animals={[
                    ...(animaisNoLote ?? []),
                    ...(registrarContextRecords?.animal
                      ? [registrarContextRecords.animal]
                      : []),
                  ]}
                  weights={pesagemData}
                  unitLabel={getWeightUnitLabel(
                    farmMeasurementConfig.weight_unit,
                  )}
                />
              )}
              {transitChecklist.enabled ? (
                <TransitChecklistResumoConfirmacao
                  purposeLabel={transitChecklistPurposeLabel}
                  gtaLabel={transitChecklistGtaLabel}
                  isInterstate={transitChecklist.isInterstate}
                  destinationUf={transitChecklist.destinationUf}
                />
              ) : null}
              {tipoManejo === "financeiro" && (
                <FinanceiroResumoConfirmacao
                  naturezaLabel={resolveFinanceiroNaturezaLabel(
                    financeiroData.natureza,
                  )}
                  contraparteNome={contraparteSelecionadaNome}
                  valorLabel={financeiroResumoValorLabel}
                  isFinanceiroSociedade={isFinanceiroSociedade}
                  quantidadeAnimais={financeiroQuantidadeAnimais}
                  precoLabel={financeiroResumoPrecoLabel}
                  pesoLabel={financeiroResumoPesoLabel}
                  showAnimaisGerados={showFinanceiroAnimaisGeradosResumo}
                  animaisGeradosCount={compraNovosAnimais.length}
                />
              )}
              {tipoManejo === "comercial" && (
                <div className="space-y-3 rounded-xl border border-border/70 bg-card p-4 shadow-sm">
                  <p className="text-xs uppercase text-muted-foreground font-semibold tracking-wider">
                    Resumo da Operação Comercial
                  </p>
                  <div className="grid gap-2 grid-cols-2">
                    <div className="rounded-lg bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900/30 p-3 text-center">
                      <p className="text-[11px] uppercase tracking-wider text-emerald-800 dark:text-emerald-300 font-medium">
                        Tipo
                      </p>
                      <p className="text-2xl font-bold text-emerald-900 dark:text-emerald-200 mt-0.5 capitalize">
                        {comercialData.operationType}
                      </p>
                    </div>
                    <div className="rounded-lg bg-blue-50/50 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/30 p-3 text-center">
                      <p className="text-[11px] uppercase tracking-wider text-blue-800 dark:text-blue-300 font-medium">
                        Valor Bruto
                      </p>
                      <p className="text-2xl font-bold text-blue-900 dark:text-blue-200 mt-0.5">
                        {comercialData.valorBruto !== ""
                          ? `R$ ${parseFloat(comercialData.valorBruto).toFixed(2)}`
                          : "—"}
                      </p>
                    </div>
                  </div>
                  <div className="space-y-1.5 pt-2 border-t border-border/40 text-sm">
                    <div className="flex justify-between py-1 border-b border-border/20">
                      <span className="text-muted-foreground">Escopo:</span>
                      <span className="font-semibold capitalize">
                        {comercialData.scope}
                      </span>
                    </div>
                    <div className="flex justify-between py-1 border-b border-border/20">
                      <span className="text-muted-foreground">
                        Quantidade de Animais:
                      </span>
                      <span className="font-semibold">
                        {comercialData.scope === "animal" &&
                        selectedAnimais.length > 0
                          ? selectedAnimais.length
                          : parseInt(comercialData.quantidadeAnimais, 10) ||
                            "—"}
                      </span>
                    </div>
                    {comercialData.commercialWeightTotal && (
                      <div className="flex justify-between py-1 border-b border-border/20">
                        <span className="text-muted-foreground">
                          Peso Vivo Total:
                        </span>
                        <span className="font-semibold">
                          {comercialData.commercialWeightTotal}{" "}
                          {commercialWeightUnit === "arroba" ? "@" : "kg"}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between py-1 border-b border-border/20">
                      <span className="text-muted-foreground">
                        Contraparte:
                      </span>
                      <span className="font-semibold">
                        {contraparteSelecionadaNome}
                      </span>
                    </div>
                    {comercialData.financeTransactionId !== "none" && (
                      <div className="flex justify-between py-1 border-b border-border/20">
                        <span className="text-muted-foreground">
                          Vínculo Financeiro:
                        </span>
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                          Vinculado
                        </span>
                      </div>
                    )}
                  </div>
                  {comercialData.observacoes && (
                    <div className="pt-2 text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">
                        Observações:
                      </span>{" "}
                      {comercialData.observacoes}
                    </div>
                  )}
                </div>
              )}
              {tipoManejo === "reproducao" && (
                <ReproducaoResumoConfirmacao
                  tipoLabel={reproducaoData.tipo}
                  resultadoDiagnostico={reproducaoData.tipo === "diagnostico" ? reproducaoData.resultadoDiagnostico : undefined}
                  animais={selectedAnimais.map((id) => {
                    const identificacao = animaisNoLote?.find((animal) => animal.id === id)?.identificacao ??
                      (registrarContextRecords?.animal?.id === id ? registrarContextRecords.animal.identificacao : null);
                    return identificacao?.trim() || "Identificação indisponível";
                  })}
                  showCriasGeradas={reproducaoData.tipo === "parto"}
                  criasGeradas={reproducaoResumoCriasGeradas}
                  reprodutorLabel={reproducaoResumoReprodutorLabel}
                  observacoes={reproducaoData.observacoes}
                />
              )}
              {tipoManejo === "ecc" && (
                <div className="space-y-3 rounded-xl border border-border/70 bg-card p-4 shadow-sm">
                  <p className="text-xs uppercase text-muted-foreground font-semibold tracking-wider">
                    Resumo do Registro de ECC
                  </p>
                  <div className="grid gap-2 grid-cols-2">
                    <div className="rounded-lg bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900/30 p-3 text-center">
                      <p className="text-[11px] uppercase tracking-wider text-emerald-800 dark:text-emerald-300 font-medium">
                        Eventos a gerar
                      </p>
                      <p className="text-2xl font-bold text-emerald-900 dark:text-emerald-200 mt-0.5">
                        {
                          selectedAnimais.filter(
                            (id) => eccData[id] && eccData[id].trim() !== "",
                          ).length
                        }
                      </p>
                    </div>
                    <div className="rounded-lg bg-amber-50/50 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/30 p-3 text-center">
                      <p className="text-[11px] uppercase tracking-wider text-amber-800 dark:text-amber-300 font-medium">
                        Animais sem ECC
                      </p>
                      <p className="text-2xl font-bold text-amber-900 dark:text-amber-200 mt-0.5">
                        {selectedAnimais.length -
                          selectedAnimais.filter(
                            (id) => eccData[id] && eccData[id].trim() !== "",
                          ).length}
                      </p>
                    </div>
                  </div>
                  <div className="max-h-40 overflow-y-auto space-y-1.5 pt-1 pr-1 border-t border-border/40">
                    {selectedAnimais.map((animalId) => {
                      const animalIdent =
                        animaisNoLote?.find((a) => a.id === animalId)
                          ?.identificacao ?? "Animal";
                      const val = eccData[animalId];
                      const obs = eccObservacoes[animalId];
                      const hasValue = val && val.trim() !== "";
                      return (
                        <div
                          key={animalId}
                          className="flex justify-between items-center text-sm py-1 border-b border-border/20 last:border-b-0"
                        >
                          <span className="text-muted-foreground font-medium">
                            {animalIdent}
                          </span>
                          <span
                            className={cn(
                              "font-semibold",
                              hasValue
                                ? "text-primary"
                                : "text-muted-foreground italic",
                            )}
                          >
                            {hasValue
                              ? `${Number(val).toFixed(2)}`
                              : "Não avaliado"}
                            {hasValue && obs ? ` (${obs})` : ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <p className="text-sm leading-relaxed text-muted-foreground">
              Registros salvos neste dispositivo podem ficar com sincronização
              pendente até a confirmação do servidor.
            </p>
            <RegistrarStickyActionBar
              step={step}
              isFinalizing={isFinalizing}
              canAdvanceToConfirm={canAdvanceToConfirm}
              tipoManejo={tipoManejo}
              sourceTaskId={sourceTaskId}
              actionStepIssues={actionStepIssues}
              advisoryWarnings={sanitaryRegistrationWarnings}
              onBack={goToChooseAction}
              onNext={goToConfirm}
              onFinalize={handleFinalize}
            />
          </CardContent>
        </Card>
      )}
    </PageContainer>
  );
};

export default Registrar;
