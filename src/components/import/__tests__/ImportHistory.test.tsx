/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import "@testing-library/jest-dom";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuth } from "@/hooks/useAuth";
import * as tracking from "@/lib/import/importTracking";

vi.mock("@/hooks/useAuth", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ supabase: { auth: {
  getSession: vi.fn(async () => ({ data: { session: { user: { id: "owner-a" } } } })),
  onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
} } }));
import { db } from "@/lib/offline/db";
import { DEFAULT_FARM_LIFECYCLE_CONFIG } from "@/lib/farms/lifecycleConfig";
import { previewAnimalsImportV2 } from "@/lib/import/importV2";
import { persistImportV2Preview } from "@/lib/import/importV2Persistence";
import { ImportHistory } from "../ImportHistory";

describe("ImportHistory", () => {
  beforeEach(async () => {
    vi.mocked(useAuth).mockReturnValue({ user: { id: "owner-a" }, localOwnership: { status: "OWNED", currentUserId: "owner-a", ownerUserId: "owner-a" } } as ReturnType<typeof useAuth>);
    await db.local_ownership.put({ key: "local-session", owner_user_id: "owner-a", updated_at: new Date().toISOString() });
    await db.local_import_lines.clear(); await db.queue_gestures.clear(); await db.queue_ops.clear(); await db.queue_rejections.clear(); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });
  it("oculta snapshot anterior quando a sessão muda para outro usuário", async () => {
    const preview = previewAnimalsImportV2({ entity: "animais", fazendaId: "farm-a", importId: "session-test", rawText: "identificacao;sexo\nOK;F\nERRO;X", existing: { animais: [], lotes: [] }, lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG });
    await persistImportV2Preview(preview, { createGestureFn: async () => "tx" });
    const view = render(<ImportHistory fazendaId="farm-a" entity="animais" />);
    expect(await screen.findByText(/Linha 3.*Erro na prévia/)).toBeInTheDocument();
    vi.mocked(useAuth).mockReturnValue({ user: { id: "owner-b" }, localOwnership: { status: "MISMATCH", currentUserId: "owner-b", ownerUserId: "owner-a" } } as ReturnType<typeof useAuth>);
    view.rerender(<ImportHistory fazendaId="farm-a" entity="animais" />);
    expect(screen.queryByText(/Linha 3.*Erro na prévia/)).not.toBeInTheDocument();
    expect(screen.getByText(/Histórico indisponível/)).toBeInTheDocument();
  });
  it("apresenta indisponibilidade quando a leitura falha", async () => {
    vi.spyOn(tracking, "loadImportHistory").mockRejectedValueOnce(new Error("owner changed"));
    render(<ImportHistory fazendaId="farm-a" entity="animais" />);
    expect(await screen.findByText(/Histórico indisponível/)).toBeInTheDocument();
  });
  it("atualiza a linha de pendente para confirmada após ACK com a tela aberta", async () => {
    const preview = previewAnimalsImportV2({ entity: "animais", fazendaId: "farm-a", importId: "live-ack", rawText: "identificacao;sexo\nACK-1;F", existing: { animais: [], lotes: [] }, lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG });
    await persistImportV2Preview(preview);
    const gesture = (await db.queue_gestures.where("fazenda_id").equals("farm-a").toArray())[0]!;
    const operation = (await db.queue_ops.where("client_tx_id").equals(gesture.client_tx_id).toArray())[0]!;
    render(<ImportHistory fazendaId="farm-a" entity="animais" />);
    expect(await screen.findByText(/Linha 2.*ACK-1.*Aguardando sincronização/)).toBeInTheDocument();
    await db.transaction("rw", db.queue_ops, db.queue_gestures, async () => {
      await db.queue_ops.delete(operation.client_op_id);
      await db.queue_gestures.update(gesture.client_tx_id, { status: "DONE", sync_result: "APPLIED", operation_results: [{ op_id: operation.client_op_id, status: "APPLIED", matched: true, recorded_at: "2026-01-01" }] });
    });
    expect(await screen.findByText(/Linha 2.*ACK-1.*Confirmado/)).toBeInTheDocument();
  });

  it("preserva identificação original de linha rejeitada ao reabrir", async () => {
    const preview = previewAnimalsImportV2({ entity: "animais", fazendaId: "farm-a", importId: "display-rejected", rawText: "identificacao;sexo;lote\nOK;F;\nÁ B;F;FANTASMA", existing: { animais: [], lotes: [] }, lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG });
    await persistImportV2Preview(preview, { createGestureFn: async () => "tx" });
    const view = render(<ImportHistory fazendaId="farm-a" entity="animais" />);
    expect(await screen.findByText(/Linha 3.*Á B.*Erro na prévia/)).toBeInTheDocument();
    view.unmount();
    render(<ImportHistory fazendaId="farm-a" entity="animais" />);
    expect(await screen.findByText(/Linha 3.*Á B.*Erro na prévia/)).toBeInTheDocument();
  });

  it("exibe resultado local por linha após sair e reabrir, sem expor outra fazenda", async () => {
    const preview = previewAnimalsImportV2({ entity: "animais", fazendaId: "farm-a", importId: "report-ui", rawText: "identificacao;sexo\nOK;F\nERRO;X", existing: { animais: [], lotes: [] }, lifecycleConfig: DEFAULT_FARM_LIFECYCLE_CONFIG });
    await persistImportV2Preview(preview, { createGestureFn: async () => { throw new Error("falha local induzida"); } });
    const view = render(<ImportHistory fazendaId="farm-a" entity="animais" />);
    expect(await screen.findByText(/Linha 2.*Falha local/)).toBeInTheDocument();
    expect(screen.getByText(/Linha 3.*Erro na prévia/)).toBeInTheDocument();
    view.unmount();
    render(<ImportHistory fazendaId="farm-a" entity="animais" />);
    expect(await screen.findByText(/Linha 3.*Erro na prévia/)).toBeInTheDocument();
    cleanup();
    render(<ImportHistory fazendaId="farm-b" entity="animais" />);
    expect(screen.queryByText(/Linha 3.*Erro na prévia/)).not.toBeInTheDocument();
  });
});
