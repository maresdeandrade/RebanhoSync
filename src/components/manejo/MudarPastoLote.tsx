import { useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";

import { db } from "@/lib/offline/db";
import { createGesture } from "@/lib/offline/ops";
import { useAuth } from "@/hooks/useAuth";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FormSection } from "@/components/ui/form-section";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import { showSuccess, showError } from "@/utils/toast";

interface MudarPastoLoteProps {
  lote: {
    id: string;
    fazenda_id: string;
    nome: string;
    pasto_id?: string | null;
  };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

export function MudarPastoLote({
  lote,
  open,
  onOpenChange,
  onSuccess,
}: MudarPastoLoteProps) {
  const { activeFarmId } = useAuth();
  const activeFarmRef = useRef(activeFarmId);
  activeFarmRef.current = activeFarmId;
  const [novoPastoId, setNovoPastoId] = useState<string>("null");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const pastos = useLiveQuery(
    () =>
      db.state_pastos
        .filter(
          (pasto) =>
            activeFarmId === lote.fazenda_id &&
            pasto.fazenda_id === lote.fazenda_id &&
            (!pasto.deleted_at || pasto.deleted_at === null),
        )
        .toArray(),
    [activeFarmId, lote.fazenda_id],
  );

  const pastoAtual = useLiveQuery(
    () => (activeFarmId === lote.fazenda_id && lote.pasto_id ? db.state_pastos.get(lote.pasto_id) : null),
    [activeFarmId, lote.fazenda_id, lote.pasto_id],
  );

  const animaisLote = useLiveQuery(
    () => db.state_animais.where("lote_id").equals(lote.id).count(),
    [lote.id],
  );

  const pastoSelecionado = pastos?.find((pasto) => pasto.id === novoPastoId);

  // Resolve o toPastoId efetivo (null = remover do pasto)
  const toPastoIdEfetivo: string | null =
    novoPastoId === "null" ? null : novoPastoId;

  // Bloqueia se o destino for o mesmo pasto atual (incluindo null→null)
  const isMesmoPasto = toPastoIdEfetivo === (lote.pasto_id ?? null);

  const handleConfirm = async () => {
    if (isMesmoPasto) return;

    setIsSubmitting(true);
    try {
      const now = new Date().toISOString();

      await createGesture(lote.fazenda_id, [{ table: "movement_lot_pasture_v1", action: "INSERT", record: {
        event_id: crypto.randomUUID(), lote_id: lote.id, from_pasto_id: lote.pasto_id ?? null,
        to_pasto_id: toPastoIdEfetivo, occurred_at: now,
      } }], { validateContext: () => {
        if (activeFarmRef.current !== lote.fazenda_id) throw new Error("LOT_PASTURE_FARM_CHANGED");
      } });
      showSuccess(`Movimentação do lote ${lote.nome} registrada localmente; aguardando confirmação do servidor.`);
      setNovoPastoId("null");
      onSuccess();
      onOpenChange(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro desconhecido";
      showError(`Erro ao mudar pasto do lote: ${msg}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Mudar pasto do lote</DialogTitle>
          <DialogDescription>
            Registre a mudança executada do lote para outro pasto.
          </DialogDescription>
        </DialogHeader>

        <FormSection
          title={lote.nome}
          actions={
            pastoAtual ? (
              <StatusBadge tone="neutral">Atual: {pastoAtual.nome}</StatusBadge>
            ) : (
              <StatusBadge tone="neutral">Sem pasto atual</StatusBadge>
            )
          }
          contentClassName="space-y-4"
        >
          <div className="space-y-2">
            <Label>Pasto de destino</Label>
            <Select value={novoPastoId} onValueChange={setNovoPastoId}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione o pasto" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="null">Nenhum (remover do pasto)</SelectItem>
                {pastos?.map((pasto) => (
                  <SelectItem key={pasto.id} value={pasto.id}>
                    {pasto.nome}
                    {pasto.capacidade_ua ? ` (${pasto.capacidade_ua} UA)` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {pastoSelecionado?.capacidade_ua && animaisLote ? (
            <div className="rounded-2xl border border-border/70 bg-muted/20 p-4">
              <div className="flex items-start gap-3">
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <StatusBadge tone="neutral">
                      {animaisLote} animal(is)
                    </StatusBadge>
                    <StatusBadge tone="neutral">
                      Capacidade {pastoSelecionado.capacidade_ua} UA
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-muted-foreground">Cabeças não equivalem a unidades animais; a capacidade não foi avaliada.</p>
                </div>
              </div>
            </div>
          ) : null}
        </FormSection>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            Cancelar
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={isSubmitting || isMesmoPasto}
          >
            {isSubmitting ? "Alterando..." : "Confirmar ajuste"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
