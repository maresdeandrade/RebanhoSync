import { useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Search } from "lucide-react";

import { db } from "@/lib/offline/db";
import { createGesture } from "@/lib/offline/ops";
import type { Animal, OperationInput } from "@/lib/offline/types";
import { buildEventGesture } from "@/lib/events/buildEventGesture";
import { EventValidationError } from "@/lib/events/validators";
import { useMovementComplianceWarning } from "@/hooks/useMovementComplianceWarning";
import { useAnimalSanitaryRestrictions } from "@/hooks/useAnimalSanitaryRestrictions";
import { SanitaryRestrictionNotice } from "./SanitaryRestrictionNotice";
import {
  loadRegulatorySurfaceSource,
} from "@/lib/sanitario/compliance/regulatoryReadModel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormSection } from "@/components/ui/form-section";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { showSuccess, showError } from "@/utils/toast";
import { useAuth } from "@/hooks/useAuth";

interface AdicionarAnimaisLoteProps {
  lote: {
    id: string;
    fazenda_id: string;
    nome: string;
  };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

function isEligibleForLotMovement(animal: Animal | undefined, lote: AdicionarAnimaisLoteProps["lote"]): animal is Animal {
  return Boolean(animal && animal.fazenda_id === lote.fazenda_id && animal.status === "ativo" && !animal.deleted_at && animal.lote_id !== lote.id);
}

async function prepareSelectedLotMovements(selectedAnimais: Set<string>, lote: AdicionarAnimaisLoteProps["lote"], now: string) {
  const animals = await db.state_animais.bulkGet([...selectedAnimais]);
  const ops: OperationInput[] = [];
  const processedAnimalIds: string[] = [];

  for (const animal of animals) {
    if (!isEligibleForLotMovement(animal, lote)) continue;
    const animalId = animal.id;

    const built = buildEventGesture({
      dominio: "movimentacao",
      fazendaId: lote.fazenda_id,
      occurredAt: now,
      animalId,
      loteId: animal.lote_id ?? null,
      fromLoteId: animal.lote_id ?? null,
      toLoteId: lote.id,
      observacoes: "Movimentacao de lote em massa",
    });

    ops.push(...built.ops);
    processedAnimalIds.push(animal.id);
  }

  return { ops, processedAnimalIds };
}

export function AdicionarAnimaisLote(props: AdicionarAnimaisLoteProps) {
  const { activeFarmId } = useAuth();
  if (!activeFarmId || activeFarmId !== props.lote.fazenda_id) return null;
  return <AdicionarAnimaisLoteContent key={JSON.stringify([activeFarmId, props.lote.fazenda_id, props.lote.id])} {...props} />;
}

function AdicionarAnimaisLoteContent({
  lote,
  open,
  onOpenChange,
  onSuccess,
}: AdicionarAnimaisLoteProps) {
  const { activeFarmId } = useAuth();
  const activeFarmRef = useRef(activeFarmId);
  activeFarmRef.current = activeFarmId;
  const [search, setSearch] = useState("");
  const [selectedAnimais, setSelectedAnimais] = useState<Set<string>>(
    new Set(),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  const animais = useLiveQuery(
    () =>
      db.state_animais
        .filter(
          (animal) =>
            activeFarmId === lote.fazenda_id && isEligibleForLotMovement(animal, lote),
        )
        .toArray(),
    [activeFarmId, lote.fazenda_id, lote.id],
  );
  const regulatorySurfaceSource = useLiveQuery(
    () => loadRegulatorySurfaceSource(lote.fazenda_id),
    [lote.fazenda_id],
  );

  const animaisFiltrados =
    animais?.filter((animal) =>
      activeFarmId === lote.fazenda_id && isEligibleForLotMovement(animal, lote) &&
      animal.identificacao?.toLowerCase().includes(search.toLowerCase()),
    ) || [];
  const complianceBlockReason = useMovementComplianceWarning(regulatorySurfaceSource);
  const sanitary = useAnimalSanitaryRestrictions(lote.fazenda_id, animais ?? []);
  const blockedAnimals = sanitary.restrictions;
  const blockedAnimalIds = new Set(
    blockedAnimals.map(({ animal }) => animal.id),
  );

  const toggleAnimal = (animalId: string) => {
    const next = new Set(selectedAnimais);
    if (next.has(animalId)) {
      next.delete(animalId);
    } else {
      next.add(animalId);
    }
    setSelectedAnimais(next);
  };

  const handleConfirm = async () => {
    if (selectedAnimais.size === 0) {
      showError("Selecione pelo menos um animal.");
      return;
    }

    setIsSubmitting(true);
    try {
      const destination = await db.state_lotes.get(lote.id);
      if (activeFarmRef.current !== lote.fazenda_id || !destination || destination.fazenda_id !== lote.fazenda_id || destination.status !== "ativo" || destination.deleted_at) {
        showError("Lote de destino indisponível ou inativo.");
        return;
      }
      const { ops, processedAnimalIds } = await prepareSelectedLotMovements(selectedAnimais, lote, new Date().toISOString());
      if (ops.length === 0) {
        showError("Nenhum animal elegivel para movimentacao.");
        return;
      }
      await createGesture(lote.fazenda_id, ops, {
        enforceOperationalMovementEligibility: true,
        validateContext: () => {
          if (activeFarmRef.current !== lote.fazenda_id) throw new Error("MOVEMENT_FARM_CHANGED");
        },
      });
      const skipped = selectedAnimais.size - processedAnimalIds.length;
      showSuccess(
        `Movimentação de ${processedAnimalIds.length} animal(is) para ${lote.nome} registrada localmente; aguardando confirmação do servidor.${skipped ? ` ${skipped} animal(is) não elegível(is) não foram incluídos.` : ""}`,
      );
      setSelectedAnimais(new Set());
      setSearch("");
      onSuccess();
      onOpenChange(false);
    } catch (error: unknown) {
      if (error instanceof Error && ["MOVEMENT_OPERATIONAL_ELIGIBILITY_CHANGED", "MOVEMENT_LOCAL_SNAPSHOT_CHANGED_RESUBMIT"].includes(error.message)) {
        showError("A elegibilidade mudou. Revise a seleção e tente novamente.");
        return;
      }
      if (error instanceof EventValidationError) {
        showError(
          error.issues[0]?.message ?? "Dados invalidos para movimentacao.",
        );
        return;
      }
      showError("Erro ao adicionar animais ao lote.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-w-3xl flex-col gap-0 overflow-hidden">
        <DialogHeader className="shrink-0 pb-4 pr-10">
          <DialogTitle>Adicionar animais ao lote</DialogTitle>
          <DialogDescription>
            Selecione os animais que serão movimentados para este lote.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
        <FormSection
          title={lote.nome}
          actions={
            <StatusBadge tone="info">
              {selectedAnimais.size} selecionado(s)
            </StatusBadge>
          }
          contentClassName="space-y-4"
        >
          <div className="relative">
            <Search className="absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Buscar por identificacao"
              className="pl-9"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>

          {animais && animaisFiltrados.length > 0 ? (
            <p className="text-xs text-muted-foreground">Role a lista para ver mais animais.</p>
          ) : null}
          <div role="region" aria-label="Animais disponíveis" tabIndex={0} className="max-h-[min(35svh,420px)] overflow-y-auto rounded-2xl border border-border/70 bg-background/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {animais === undefined ? (
              <div role="status" className="px-4 py-10 text-center text-sm text-muted-foreground">Carregando animais...</div>
            ) : animaisFiltrados.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-muted-foreground">
                {search
                  ? "Nenhum animal encontrado para a busca atual."
                  : "Nenhum animal disponivel fora deste lote."}
              </div>
            ) : (
              <div className="divide-y divide-border/70">
                {animaisFiltrados.map((animal) => (
                  <label
                    key={animal.id}
                    className="flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/30"
                  >
                    <Checkbox
                      checked={selectedAnimais.has(animal.id)}
                      onCheckedChange={() => toggleAnimal(animal.id)}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="font-medium text-foreground">
                        {animal.identificacao}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <StatusBadge tone="neutral">
                          {animal.sexo === "M" ? "Macho" : "Femea"}
                        </StatusBadge>
                        <StatusBadge tone="neutral">
                          {animal.lote_id ? "Em outro lote" : "Sem lote"}
                        </StatusBadge>
                        {blockedAnimalIds.has(animal.id) ? (
                          <StatusBadge tone="danger">
                            Alerta sanitario
                          </StatusBadge>
                        ) : null}
                      </div>
                    </div>
                    {blockedAnimalIds.has(animal.id) ? (
                      <span className="text-xs text-amber-700">
                        Restricao informada; registro nao e autorizacao de transito.
                      </span>
                    ) : null}
                  </label>
                ))}
              </div>
            )}
          </div>

          {selectedAnimais.size > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border/70 bg-muted/20 px-4 py-3">
              <StatusBadge tone="neutral">Entrada em massa</StatusBadge>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSelectedAnimais(new Set())}
              >
                Limpar selecao
              </Button>
            </div>
          ) : null}

          <SanitaryRestrictionNotice {...sanitary} regulatoryMessage={complianceBlockReason} />
        </FormSection>
        </div>

        <DialogFooter className="shrink-0">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            Cancelar
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={
              isSubmitting ||
              selectedAnimais.size === 0
            }
          >
            {isSubmitting
              ? "Adicionando..."
              : `Adicionar ${selectedAnimais.size}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
