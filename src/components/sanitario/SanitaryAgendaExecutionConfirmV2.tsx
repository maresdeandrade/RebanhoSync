import { deterministicUuidFromText } from "@/lib/reproduction/deterministicUuid";
import { useEffect, useMemo, useRef, useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { db } from "@/lib/offline/db";
import type {
  Insumo,
  InsumoLote,
  SanitarioProdutoLocalV2,
  SanitarioProdutoClassLinkLocalV2,
  SanitarioProductClassLocalV2,
} from "@/lib/offline/types";
import {
  formatSanitaryProductClassLabelV2,
  type SanitaryLocalAgendaListItemV2,
} from "@/lib/sanitario/agenda/sanitaryLocalAgendaManagementV2";
import { formatMissingTechnicalProductMessageV2 } from "@/lib/sanitario/execution/sanitaryProductAvailabilityPresentationV2";
import {
  productMatchesTechnicalRequirementV2,
  resolveClassKeysByGroupV2,
} from "@/lib/sanitario/execution/sanitaryProductClassLinkV2";
import type {
  ExecuteSanitaryAgendaInputV2,
  SanitaryAgendaBatchResultV2,
} from "@/lib/sanitario/execution/sanitaryAgendaExecutionV2";

type ExecutionPayload = Omit<ExecuteSanitaryAgendaInputV2, "fazendaId">;

function executionApplication(dosesPerAnimal: string, route: string, executionUnit: string): ExecutionPayload["application"] {
  if (!dosesPerAnimal && !route.trim()) return undefined;
  return {
    dose: dosesPerAnimal ? Number(dosesPerAnimal) : null,
    doseUnit: executionUnit,
    route: route.trim() || null,
  };
}

export type SanitaryExecutionInventoryLotOptionV2 = {
  id: string;
  label: string;
  productId: string;
  unit: string;
  balanceLabel: string;
};

export type SanitaryExecutionProductOptionV2 = {
  id: string;
  label: string;
  name: string;
  productClass: string | null;
  source: "catalog_product" | "inventory_supply";
  weakTechnicalLink?: boolean;
  warning?: string | null;
};

type Props = {
  items: SanitaryLocalAgendaListItemV2[];
  open: boolean;
  defaultResponsibleName?: string | null;
  productOptions?: SanitaryExecutionProductOptionV2[];
  inventoryLotOptions?: SanitaryExecutionInventoryLotOptionV2[];
  onOpenChange: (open: boolean) => void;
  onConfirm: (
    payloads: ExecutionPayload[],
  ) => Promise<SanitaryAgendaBatchResultV2>;
};

function localDateTimeKey() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function operationId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function requiresProduct(
  item: SanitaryLocalAgendaListItemV2 | null | undefined,
) {
  return item
    ? ["specific_product", "product_class", "product_class_group"].includes(
        item.productRequirementKind,
      )
    : false;
}

function sameValue<T>(
  items: T[],
  read: (item: T) => string | number | null | undefined,
) {
  const values = Array.from(
    new Set(
      items
        .map(read)
        .filter(
          (value): value is string | number =>
            value !== null && value !== undefined && value !== "",
        ),
    ),
  );
  return values.length === 1 ? values[0] : null;
}

function formatDate(value: string | undefined) {
  if (!value) return "Data não informada";
  const [year, month, day] = value.split("-");
  return year && month && day
    ? `${day}/${month}/${year}`
    : "Data não informada";
}

function productLabel(product: SanitarioProdutoLocalV2) {
  return [product.nome_comercial, product.fabricante]
    .filter(Boolean)
    .join(" · ");
}

function formatUnit(value: string, quantity: number) {
  if (value === "dose" && quantity !== 1) return "doses";
  return value;
}

function lotLabel(lot: InsumoLote) {
  const base = lot.identificacao_lote?.trim() || "Lote sem identificação";
  const saldo = `${lot.saldo_atual_base} ${formatUnit(lot.unidade_base, lot.saldo_atual_base)}`;
  return `${base} · saldo ${saldo}`;
}

function supplyLabel(supply: Insumo) {
  return [supply.nome, supply.categoria].filter(Boolean).join(" · ");
}

function compatibleProduct(
  product: SanitarioProdutoLocalV2,
  item: SanitaryLocalAgendaListItemV2,
  classesByGroup: Map<string, Set<string> | null>,
  productClassLinks: SanitarioProdutoClassLinkLocalV2[],
  productClasses: SanitarioProductClassLocalV2[],
  fazendaId: string | null,
) {
  if (
    item.productRequirementKind === "specific_product" &&
    item.plannedProductId
  ) {
    return product.id === item.plannedProductId;
  }
  if (item.productRequirementKind === "product_class" && item.productClass) {
    return productMatchesTechnicalRequirementV2(
      product.id,
      item.productClass,
      productClassLinks,
      productClasses,
      fazendaId,
    );
  }
  if (
    item.productRequirementKind === "product_class_group" &&
    item.productClassGroupId
  ) {
    const classIds = classesByGroup.get(item.productClassGroupId);
    return Boolean(
      classIds &&
        classIds.size > 0 &&
        [...classIds].some((classKey) =>
          productMatchesTechnicalRequirementV2(
            product.id,
            classKey,
            productClassLinks,
            productClasses,
            fazendaId,
          ),
        ),
    );
  }
  return item.productRequirementKind === "none";
}

function compatibleSupplyByFallback(
  supply: Insumo,
  item: SanitaryLocalAgendaListItemV2,
) {
  if (supply.tipo !== "sanitario" || !supply.ativo || supply.deleted_at)
    return false;
  if (item.productRequirementKind === "none") return true;
  // A free-text inventory match cannot prove any required technical rule.
  // The catalog product (or its explicit technical link) is the only safe
  // source for class, indication, species and formulation compatibility.
  return false;
}

// eslint-disable-next-line react-refresh/only-export-components
export async function loadSanitaryAgendaExecutionOptionsV2(
  items: SanitaryLocalAgendaListItemV2[],
  mode: "prospective" | "executed_fact" = "prospective",
) {
  const fazendaId = items[0]?.fazendaId ?? null;
  const [products, productClassLinks, groupMembers, supplies, lots, productClasses] =
    await Promise.all([
      db.catalog_sanitario_produtos_v2.toArray(),
      db.catalog_sanitario_produto_class_links_v2.toArray(),
      db.catalog_sanitario_product_class_group_members_v2.toArray(),
      fazendaId
        ? db.state_insumos.where("fazenda_id").equals(fazendaId).toArray()
        : [],
      fazendaId
        ? db.state_insumo_lotes.where("fazenda_id").equals(fazendaId).toArray()
        : [],
      db.catalog_sanitario_product_classes_v2.toArray(),
    ]);
  const classesByGroup = resolveClassKeysByGroupV2(
    productClasses,
    groupMembers,
    fazendaId,
  );
  const productsById = new Map(
    products.filter((product) => !product.deleted_at).map((product) => [product.id, product]),
  );
  const catalogProductOptions = products
    .filter((product) => !product.deleted_at)
    .filter((product) =>
      items.every((item) =>
        (mode === "executed_fact" && ["product_class", "product_class_group"].includes(item.productRequirementKind)) || compatibleProduct(
          product,
          item,
          classesByGroup,
          productClassLinks,
          productClasses,
          fazendaId,
        ),
      ),
    )
    .map((product) => ({
      id: product.id,
      label: productLabel(product),
      name: product.nome_comercial,
      productClass: product.classe ?? null,
      source: "catalog_product" as const,
      weakTechnicalLink: !items.every(item => compatibleProduct(product, item, classesByGroup, productClassLinks, productClasses, fazendaId)),
      warning: !items.every(item => compatibleProduct(product, item, classesByGroup, productClassLinks, productClasses, fazendaId))
        ? "Correspondência técnica não comprovada. Declare somente aplicação já realizada; este registro não comprova cumprimento do protocolo nem autoriza aplicação futura."
        : product.status_curatorial === "ativo"
          ? null
          : "Produto com conferência técnica pendente ou restrição no catálogo. Registre somente uma aplicação já realizada; este registro não autoriza nova aplicação nem comprova carência.",
    }));
  const existingOptionIds = new Set(
    catalogProductOptions.map((product) => product.id),
  );
  const supplyOptions = supplies
    .filter(
      (supply) =>
        !supply.deleted_at && supply.tipo === "sanitario" && supply.ativo,
    )
    .filter((supply) =>
      items.every((item) =>
        compatibleSupply(
          supply,
          item,
          productsById,
          classesByGroup,
          productClassLinks,
          productClasses,
          fazendaId,
        ),
      ),
    )
    .map((supply) => {
      const linkedProductId = explicitSanitaryProductId(supply)!;
      const id = linkedProductId;
      return {
        id,
        label: supplyLabel(supply),
        name: supply.nome,
        productClass: null,
        source: "inventory_supply" as const,
        weakTechnicalLink: false,
        warning: null,
        supplyId: supply.id,
      };
    })
    .filter(
      (option, index, all) =>
        all.findIndex((entry) => entry.id === option.id) === index,
    )
    .filter((option) => existingOptionIds.has(option.id));
  const productOptions = [...catalogProductOptions, ...supplyOptions];
  const productIdBySupply = new Map<string, string>();
  for (const supply of supplies) {
    const linkedOptionId = explicitSanitaryProductId(supply);
    if (
      linkedOptionId &&
      productOptions.some((option) => option.id === linkedOptionId)
    ) {
      productIdBySupply.set(supply.id, linkedOptionId);
    }
  }
  const inventoryLotOptions = lots
    .filter(
      (lot) =>
        !lot.deleted_at &&
        lot.status === "ativo" &&
        lot.saldo_atual_base > 0 &&
        productIdBySupply.has(lot.insumo_id),
    )
    .map((lot) => ({
      id: lot.id,
      label: lotLabel(lot),
      productId: productIdBySupply.get(lot.insumo_id)!,
      unit: lot.unidade_base,
      balanceLabel: `${lot.saldo_atual_base} ${formatUnit(lot.unidade_base, lot.saldo_atual_base)}`,
    }));
  return { productOptions, inventoryLotOptions };
}

function explicitSanitaryProductId(supply: Insumo) {
  const value = supply.sanitario_produto_v2_id;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function compatibleSupply(
  supply: Insumo,
  item: SanitaryLocalAgendaListItemV2,
  productsById: Map<string, SanitarioProdutoLocalV2>,
  classesByGroup: Map<string, Set<string> | null>,
  productClassLinks: SanitarioProdutoClassLinkLocalV2[],
  productClasses: SanitarioProductClassLocalV2[],
  fazendaId: string | null,
) {
  if (supply.tipo !== "sanitario" || !supply.ativo || supply.deleted_at)
    return false;
  const productId = explicitSanitaryProductId(supply);
  const product = productId ? productsById.get(productId) : undefined;
  return (
    Boolean(
      product &&
        compatibleProduct(
          product,
          item,
          classesByGroup,
          productClassLinks,
          productClasses,
          fazendaId,
        ),
    ) ||
    compatibleSupplyByFallback(supply, item)
  );
}

export function SanitaryAgendaExecutionConfirmV2({
  items,
  open,
  defaultResponsibleName,
  productOptions: injectedProductOptions,
  inventoryLotOptions: injectedInventoryLotOptions,
  onOpenChange,
  onConfirm,
}: Props) {
  const item = items[0] ?? null;
  const [selectedAnimals, setSelectedAnimals] = useState<string[]>([]);
  const [doseUnit, setDoseUnit] = useState("ml");
  const totalAnimals = selectedAnimals.length;
  const [executedAt, setExecutedAt] = useState(localDateTimeKey());
  const [dayOnly, setDayOnly] = useState(false);
  const neonatal = items.length === 1 && Boolean(items[0]?.neonatal);
  const [productOptions, setProductOptions] = useState<
    SanitaryExecutionProductOptionV2[]
  >([]);
  const [inventoryLotOptions, setInventoryLotOptions] = useState<
    SanitaryExecutionInventoryLotOptionV2[]
  >([]);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [inventoryLotId, setInventoryLotId] = useState("");
  const [dosesPerAnimal, setDosesPerAnimal] = useState("1");
  const [extraDoses, setExtraDoses] = useState("0");
  const [route, setRoute] = useState("");
  const [responsibleName, setResponsibleName] = useState("");
  const [notes, setNotes] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [batchClientOpId, setBatchClientOpId] = useState("");
  const [batchResult, setBatchResult] =
    useState<SanitaryAgendaBatchResultV2 | null>(null);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [retryPayloads, setRetryPayloads] = useState<ExecutionPayload[] | null>(
    null,
  );
  const retryPayloadsRef = useRef(retryPayloads);
  retryPayloadsRef.current = retryPayloads;
  const ambiguousRetryPending = Boolean(submissionError && retryPayloads?.length);
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && ambiguousRetryPending) return;
    onOpenChange(nextOpen);
  };
  const openedItemsKey = useRef<string | null>(null);
  const itemsKey = JSON.stringify(items.map((entry) => entry.id));
  const productRequired = items.some(requiresProduct);
  const productClassGroupWarning = items.some(
    (entry) => entry.productRequirementKind === "product_class_group",
  );
  const commonProductClass = useMemo(
    () => sameValue(items, (entry) => entry.productClass),
    [items],
  );
  const commonProductClassLabel =
    formatSanitaryProductClassLabelV2(
      typeof commonProductClass === "string" ? commonProductClass : null,
    ) ??
    item?.productClassLabel ??
    "Classe não informada";
  const hasDivergentSuggestions =
    items.length > 1 &&
    (sameValue(items, (entry) => entry.suggestedDose) === null ||
      sameValue(items, (entry) => entry.suggestedDoseUnit) === null ||
      sameValue(items, (entry) => entry.suggestedRoute) === null);
  const selectedProduct =
    productOptions.find((option) => option.id === selectedProductId) ?? null;
  const compatibleLots = inventoryLotOptions.filter(
    (option) => !selectedProductId || option.productId === selectedProductId,
  );
  const selectedLot =
    compatibleLots.find((option) => option.id === inventoryLotId) ?? null;
  const dosesPerAnimalNumber = Number(dosesPerAnimal);
  const extraDosesNumber = Number(extraDoses);
  const plannedDoses =
    Number.isFinite(dosesPerAnimalNumber) && dosesPerAnimalNumber > 0
      ? Number((dosesPerAnimalNumber * totalAnimals).toFixed(4))
      : 0;
  const totalDoses =
    plannedDoses +
    (Number.isFinite(extraDosesNumber) && extraDosesNumber > 0
      ? extraDosesNumber
      : 0);
  const executionUnit = selectedLot?.unit ?? doseUnit;

  useEffect(() => {
    if (!open) return;
    const sameItems = openedItemsKey.current === itemsKey;
    openedItemsKey.current = itemsKey;
    if (sameItems && retryPayloadsRef.current?.length) {
      setConfirmed(false);
      return;
    }
    const initialDose = sameValue(items, (entry) => entry.suggestedDose);
    const initialRoute = sameValue(items, (entry) => entry.suggestedRoute);
    setSelectedAnimals(
      items.flatMap((entry) =>
        (entry.animalOptions ?? [])
          .filter((a) => !a.recognized)
          .map((a) => `${entry.id}:${a.id}`),
      ),
    );
    setDoseUnit((items[0]?.suggestedDoseUnit ?? "ml").toLowerCase());
    setExecutedAt(localDateTimeKey());
    setDayOnly(false);
    setSelectedProductId("");
    setInventoryLotId("");
    setDosesPerAnimal(
      typeof initialDose === "number" && initialDose > 0
        ? String(initialDose)
        : "1",
    );
    setExtraDoses("0");
    setRoute(typeof initialRoute === "string" ? initialRoute : "");
    setResponsibleName(defaultResponsibleName?.trim() ?? "");
    setNotes("");
    setConfirmed(false);
    setBatchResult(null);
    setSubmissionError(null);
    setRetryPayloads(null);
    setBatchClientOpId(`sanitary-agenda-batch-v2:${operationId()}`);
  }, [defaultResponsibleName, items, itemsKey, open]);

  useEffect(() => {
    if (!open) return;
    if (injectedProductOptions || injectedInventoryLotOptions) {
      setProductOptions(injectedProductOptions ?? []);
      setInventoryLotOptions(injectedInventoryLotOptions ?? []);
      return;
    }
    let cancelled = false;
    loadSanitaryAgendaExecutionOptionsV2(items, "executed_fact")
      .then((options) => {
        if (cancelled) return;
        setProductOptions(options.productOptions);
        setInventoryLotOptions(options.inventoryLotOptions);
      })
      .catch(() => {
        if (cancelled) return;
        setProductOptions([]);
        setInventoryLotOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [injectedInventoryLotOptions, injectedProductOptions, items, open]);

  useEffect(() => {
    if (!open || selectedProductId) return;
    const plannedProductId = sameValue(
      items,
      (entry) => entry.plannedProductId,
    );
    if (
      !neonatal && typeof plannedProductId === "string" &&
      productOptions.some((option) => option.id === plannedProductId)
    ) {
      setSelectedProductId(plannedProductId);
      return;
    }
    if (!neonatal && productOptions.length === 1) {
      setSelectedProductId(productOptions[0].id);
    }
  }, [items, neonatal, open, productOptions, selectedProductId]);

  useEffect(() => {
    if (!selectedProductId) {
      setInventoryLotId("");
      return;
    }
    const lots = inventoryLotOptions.filter(
      (option) => option.productId === selectedProductId,
    );
    if (lots.length === 1) {
      setInventoryLotId(lots[0].id);
    } else if (!lots.some((option) => option.id === inventoryLotId)) {
      setInventoryLotId("");
    }
  }, [inventoryLotId, inventoryLotOptions, selectedProductId]);

  const canSubmit = useMemo(() => {
    if (items.length === 0 || !confirmed || !executedAt || !totalAnimals)
      return false;
    if (productRequired && !selectedProductId) return false;
    if (
      (productRequired || selectedProductId) &&
      (!dosesPerAnimal || totalDoses <= 0 || !route.trim())
    ) {
      return false;
    }
    return true;
  }, [
    items.length,
    totalAnimals,
    confirmed,
    executedAt,
    productRequired,
    selectedProductId,
    dosesPerAnimal,
    totalDoses,
    route,
  ]);

  const submit = async () => {
    if (
      submittingRef.current ||
      items.length === 0 ||
      !canSubmit ||
      (selectedProductId && !selectedProduct)
    )
      return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmissionError(null);
    let payloads: ExecutionPayload[] = retryPayloads ?? [];
    try {
      if (!retryPayloads) {
        payloads = items
          .filter((entry) =>
            selectedAnimals.some((id) => id.startsWith(`${entry.id}:`)),
          )
          .map((entry, index): ExecutionPayload => {
            const quantityForAgenda =
              inventoryLotId.trim() && totalDoses && totalAnimals > 0
                ? Number(
                    (
                      (totalDoses *
                        selectedAnimals.filter((id) =>
                          id.startsWith(`${entry.id}:`),
                        ).length) /
                      totalAnimals
                    ).toFixed(4),
                  )
                : null;
            return {
              agendaId: entry.id,
              animalIds: entry.neonatal ? undefined : selectedAnimals
                .filter((id) => id.startsWith(`${entry.id}:`))
                .map((id) => id.slice(entry.id.length + 1)),
              clientOpId: deterministicUuidFromText(
                `${batchClientOpId}:${index + 1}:${entry.id}`,
              ),
              executedAt,
              occurrencePrecision: dayOnly ? "day" : undefined,
              registrationMode: "executed_fact" as const,
              responsibleName: responsibleName.trim() || undefined,
              notes: notes.trim() || undefined,
              product: selectedProduct
                ? {
                    productId: selectedProduct.id,
                    productName: selectedProduct.name,
                    productClass:
                      entry.productClass,
                    productClassGroupId: entry.productClassGroupId,
                    inventoryLotId: inventoryLotId.trim() || undefined,
                    quantityConsumed: quantityForAgenda,
                    unit: executionUnit,
                  }
                : undefined,
              application: entry.neonatal && !selectedProduct ? undefined : executionApplication(dosesPerAnimal, route, executionUnit),
              confirmation: {
                userConfirmedExecution: true,
                userConfirmedStockMovement: Boolean(inventoryLotId.trim()),
                userConfirmedWithdrawal: Boolean(selectedProduct),
              },
            };
          });
      }
      const result = await onConfirm(payloads);
      const retryableIds = new Set(
        result.items
          .filter((entry) => entry.retryAvailable)
          .map((entry) => entry.clientOpId),
      );
      setBatchResult(result);
      setRetryPayloads(
        retryableIds.size > 0
          ? payloads.filter((payload) => retryableIds.has(payload.clientOpId))
          : null,
      );
    } catch (error) {
      const detail = error instanceof Error && error.message.trim()
        ? error.message.trim()
        : "Erro inesperado ao confirmar o resultado.";
      if (payloads.length > 0) {
        setSubmissionError(
          `Não foi possível confirmar o resultado. ${detail} Mantenha esta janela aberta; o reenvio preservará data, hora, identidade e dados originais.`,
        );
        setRetryPayloads(payloads);
      } else {
        setSubmissionError(`Não foi possível confirmar o resultado. ${detail}`);
      }
      setConfirmed(false);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Executar agenda sanitária</DialogTitle>
          <DialogDescription>
            Esta ação registra um evento sanitário executado.
          </DialogDescription>
        </DialogHeader>

        {submissionError ? (
          <p role="alert" className="text-sm text-destructive">{submissionError}</p>
        ) : null}

        {item ? (
          <div className="space-y-4">
            <section
              className="rounded-lg border border-border bg-muted/30 p-3 text-sm"
              aria-label="Resumo"
            >
              <p className="font-medium">{item.protocolLabel}</p>
              <p className="text-muted-foreground">{item.itemLabel}</p>
              <p className="text-muted-foreground">
                {items.length === 1
                  ? `Alvo: ${item.target.label}`
                  : `${items.length} agendas compatíveis · ${totalAnimals} animal(is)`}
                {" · "}Planejada para {formatDate(item.plannedFor)}
              </p>
            </section>

            <fieldset className="max-h-48 overflow-auto rounded-lg border p-3">
              <legend>Animais deste grupo ({totalAnimals})</legend>
              {items.flatMap((entry) =>
                (entry.animalOptions ?? []).map((animal) => {
                  const key = `${entry.id}:${animal.id}`;
                  return (
                    <label
                      key={key}
                      className="flex items-center gap-2 py-1 text-sm"
                    >
                      <Checkbox
                        checked={selectedAnimals.includes(key)}
                        onCheckedChange={(checked) =>
                          setSelectedAnimals((current) =>
                            checked
                              ? [...current, key]
                              : current.filter((id) => id !== key),
                          )
                        }
                      />
                      {animal.label}
                      {animal.recognized ? " ?? já possui atendimento" : ""}
                    </label>
                  );
                }),
              )}
            </fieldset>
            <label className="block text-sm">
              Unidade da dose
              <select
                aria-label="Unidade da dose"
                value={doseUnit}
                disabled={Boolean(selectedLot)}
                onChange={(event) => setDoseUnit(event.target.value)}
              >
                {["ml", "l", "g", "kg", "un", "dose"].map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid gap-3 rounded-lg border border-border p-3 text-sm text-muted-foreground">
              <p>
                Registre somente uma aplicação já realizada, com produto real,
                dose e via.
              </p>
              <p>
                Registrar o fato não autoriza nova aplicação nem comprova
                regularidade ou carência.
              </p>
              <p>Agenda deixará de ser apenas intenção futura.</p>
              <p>
                Estoque e carência só serão gerados quando houver dados e regra
                explícita.
              </p>
              {productClassGroupWarning ? (
                <p className="text-amber-700">
                  Grupo técnico não define dose nem carência. A carência só será
                  calculada se houver regra explícita para o produto executado.
                </p>
              ) : null}
              {selectedProductId && !inventoryLotId.trim() ? (
                <p className="text-amber-700">
                  Produto selecionado sem baixa de estoque.
                </p>
              ) : null}
              {selectedProduct?.warning ? (
                <p className="text-amber-700">{selectedProduct.warning}</p>
              ) : null}
            </div>

            <section
              className="grid gap-3 md:grid-cols-2"
              aria-label="Produto e aplicação"
            >
              <label className="space-y-1 text-sm">
                <span className="font-medium">{dayOnly ? "Data da execução" : "Data e hora da execução (horário local)"}</span>
                <Input
                  aria-label={dayOnly ? "Data da execução" : "Data e hora da execução (horário local)"}
                  type={dayOnly ? "date" : "datetime-local"}
                  value={executedAt}
                  disabled={Boolean(retryPayloads?.length)}
                  onChange={(event) => setExecutedAt(event.target.value)}
                />
                {retryPayloads?.length ? (
                  <p className="text-xs text-muted-foreground">
                    O retry mantém a data, hora e identidade originais.
                  </p>
                ) : null}
              </label>
              {neonatal && <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={dayOnly} disabled={Boolean(retryPayloads?.length)} onCheckedChange={(checked) => {
                  setDayOnly(checked === true);
                  setExecutedAt(checked === true ? "" : localDateTimeKey());
                }} />
                Sei somente a data da execução
              </label>}
              <label className="space-y-1 text-sm">
                <span className="font-medium">Responsável</span>
                <Input
                  aria-label="Responsável"
                  value={responsibleName}
                  onChange={(event) => setResponsibleName(event.target.value)}
                />
              </label>
              <label className="space-y-1 text-sm md:col-span-2">
                <span className="font-medium">
                  Produto real{productRequired ? " obrigatório" : ""}
                </span>
                <Select
                  value={selectedProductId}
                  onValueChange={setSelectedProductId}
                >
                  <SelectTrigger aria-label="Produto real">
                    <SelectValue placeholder="Selecionar produto cadastrado" />
                  </SelectTrigger>
                  <SelectContent>
                    {productOptions.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {productRequired && productOptions.length === 0 ? (
                  <p className="text-xs text-amber-700">
                    {formatMissingTechnicalProductMessageV2(
                      item?.productRequirementKind ?? "none",
                      "execution",
                    )}
                  </p>
                ) : null}
              </label>
              <div className="rounded-lg border border-border p-3 text-sm">
                <div className="text-muted-foreground">Classe do produto</div>
                <div className="font-medium">{commonProductClassLabel}</div>
              </div>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Via</span>
                <Input
                  aria-label="Via"
                  value={route}
                  onChange={(event) => setRoute(event.target.value)}
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Doses por animal</span>
                <Input
                  aria-label="Doses por animal"
                  type="number"
                  min="0"
                  step="0.01"
                  value={dosesPerAnimal}
                  onChange={(event) => setDosesPerAnimal(event.target.value)}
                />
              </label>
              <div className="rounded-lg border border-border p-3 text-sm">
                <div className="text-muted-foreground">Doses previstas</div>
                <div className="font-medium">
                  {plannedDoses} {formatUnit(executionUnit, plannedDoses)}
                </div>
              </div>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Doses extras/perda</span>
                <Input
                  aria-label="Doses extras/perda"
                  type="number"
                  min="0"
                  step="1"
                  value={extraDoses}
                  onChange={(event) => setExtraDoses(event.target.value)}
                />
              </label>
              <div className="rounded-lg border border-border p-3 text-sm">
                <div className="text-muted-foreground">
                  Total de doses usadas
                </div>
                <div className="font-medium">
                  {totalDoses} {formatUnit(executionUnit, totalDoses)}
                </div>
              </div>
              {hasDivergentSuggestions ? (
                <p className="text-sm text-amber-700 md:col-span-2">
                  Quantidade não preenchida automaticamente porque há
                  divergência entre animais, produto ou unidade.
                </p>
              ) : null}
            </section>

            <section
              className="grid gap-3 md:grid-cols-2"
              aria-label="Estoque opcional"
            >
              <label className="space-y-1 text-sm">
                <span className="font-medium">Lote de estoque</span>
                <Select
                  value={inventoryLotId}
                  onValueChange={setInventoryLotId}
                  disabled={compatibleLots.length === 0}
                >
                  <SelectTrigger aria-label="Lote de estoque">
                    <SelectValue
                      placeholder={
                        compatibleLots.length
                          ? "Selecionar lote"
                          : "Sem lote compatível"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {compatibleLots.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selectedLot ? (
                  <p className="text-xs text-muted-foreground">
                    Saldo disponível: {selectedLot.balanceLabel}
                  </p>
                ) : null}
              </label>
            </section>

            <details className="rounded-lg border border-border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                Observação
              </summary>
              <Textarea
                className="mt-3"
                aria-label="Observação"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </details>

            <label className="flex items-center gap-2 rounded-lg border border-border p-3 text-sm">
              <Checkbox
                checked={confirmed}
                onCheckedChange={(value) => setConfirmed(value === true)}
                aria-label="Confirmo que este manejo sanitário foi executado."
              />
              <span>Confirmo que este manejo sanitário foi executado.</span>
            </label>
          </div>
        ) : null}

        {batchResult ? (
          <section
            className="space-y-2 rounded-lg border border-border p-3 text-sm"
            aria-label="Resultado da execução agrupada"
          >
            <p className="font-medium">Resultado por agenda</p>
            {batchResult.items.map((resultItem) => {
              const agendaItem = items.find(
                (entry) => entry.id === resultItem.agendaId,
              );
              const statusLabel =
                resultItem.status === "EXECUTADO"
                  ? "Salvo localmente · aguarda sincronização"
                  : resultItem.status === "FALHOU"
                    ? "Falhou"
                    : "Não executado";
              return (
                <div
                  key={resultItem.clientOpId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2"
                >
                  <span>{agendaItem?.target.label ?? "Agenda sanitária"}</span>
                  <span className="font-medium">{statusLabel}</span>
                  {resultItem.errorMessage ? (
                    <p role="alert" className="basis-full text-sm text-destructive">
                      {resultItem.errorMessage}
                    </p>
                  ) : null}
                  {resultItem.retryAvailable ? (
                    <span className="basis-full text-xs text-amber-700">
                      Retry disponível
                    </span>
                  ) : null}
                </div>
              );
            })}
          </section>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOpenChange(false)}
          >
            Voltar
          </Button>
          <Button
            type="button"
            disabled={!canSubmit || submitting}
            onClick={submit}
          >
            {submitting
              ? "Executando..."
              : retryPayloads
                ? `Reenviar ${retryPayloads.length} pendente(s)`
                : "Confirmar execução"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
