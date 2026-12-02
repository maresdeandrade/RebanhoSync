import { useAuth } from "@/hooks/useAuth";
import { useLiveQuery } from "dexie-react-hooks";
import { loadImportHistory } from "@/lib/import/importTracking";
import type { ImportEntity } from "@/lib/import/importV2";

const labels = { pending: "Aguardando sincronização", applied: "Confirmado", rejected: "Rejeitado", unknown: "Confirmação indisponível", preview_error: "Erro na prévia", retryable: "Falha local: tente novamente", not_submitted: "Não enviada", conflict: "Conflito na prévia" } as const;

export function ImportHistory({ fazendaId, entity }: { fazendaId: string | null | undefined; entity: ImportEntity }) {
  const { user, localOwnership } = useAuth();
  const userId = user?.id ?? null;
  const ownershipValid = Boolean(userId && localOwnership?.status === "OWNED" && localOwnership.currentUserId === userId && localOwnership.ownerUserId === userId);
  const snapshot = useLiveQuery(async () => {
    if (!fazendaId || !ownershipValid) return undefined;
    try { return { fazendaId, userId, rows: await loadImportHistory(fazendaId, entity), unavailable: false }; }
    catch { return { fazendaId, userId, rows: [], unavailable: true }; }
  }, [fazendaId, entity, userId, ownershipValid]);
  if (!fazendaId) return null;
  if (!ownershipValid || (snapshot?.fazendaId === fazendaId && snapshot.userId === userId && snapshot.unavailable)) {
    return <p role="status">Histórico indisponível neste aparelho.</p>;
  }
  if (snapshot?.fazendaId !== fazendaId || snapshot.userId !== userId || !snapshot.rows.length) return null;
  const { rows } = snapshot;
  return <section aria-label="Acompanhamento das importações" className="space-y-2 rounded-xl border p-4">
    <h2 className="font-semibold">Acompanhamento das importações neste aparelho</h2>
    <p className="text-sm text-muted-foreground">O resultado remoto é confirmado por linha; registros salvos localmente podem ainda estar pendentes.</p>
    <ul className="max-h-80 space-y-2 overflow-y-auto">
      {rows.map((row) => <li key={`${row.importId}-${row.lineNumber}`} className="rounded border p-2 text-sm">
        <span>Importação {row.importId.slice(0, 8)} · Linha {row.lineNumber} · {row.identity} · {labels[row.status]}</span>
        {row.reason && <p>{row.reason}</p>}
      </li>)}
    </ul>
  </section>;
}
