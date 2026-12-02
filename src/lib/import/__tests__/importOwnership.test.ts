/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: "user-a" as string | null, listener: null as ((event: string, session: { user: { id: string } } | null) => void) | null }));
vi.mock("@/lib/supabase", () => ({ supabase: { auth: {
  getSession: async () => ({ data: { session: auth.user ? { user: { id: auth.user } } : null } }),
  onAuthStateChange: (listener: typeof auth.listener) => { auth.listener = listener; return { data: { subscription: { unsubscribe: () => { auth.listener = null; } } } }; },
} } }));
import { db } from "@/lib/offline/db";
import { createGesture } from "@/lib/offline/ops";
import { previewPastosImportV2 } from "../importV2";
import { persistImportV2Preview } from "../importV2Persistence";
import { loadImportHistory } from "../importTracking";
const preview = () => previewPastosImportV2({ entity: "pastos", fazendaId: "farm-a", importId: "i-1", rawText: "nome;area_ha\nP1;1", existing: { pastos: [] } });
function changeUser(user: string | null) { auth.user = user; auth.listener?.("SIGNED_IN", user ? { user: { id: user } } : null); }
describe("importação — isolamento de sessão", () => {
  beforeEach(async () => { auth.user = "user-a"; auth.listener = null; await db.local_ownership.clear(); await db.local_ownership.put({ key: "local-session", owner_user_id: "user-a", updated_at: "now" }); await db.local_import_lines.clear(); await db.state_pastos.clear(); await db.queue_gestures.clear(); await db.queue_ops.clear(); await db.queue_rejections.clear(); vi.restoreAllMocks(); });
  it("bloqueia leitura e escrita quando owner não corresponde à sessão", async () => {
    auth.user = "user-b";
    await expect(loadImportHistory("farm-a", "pastos")).rejects.toThrow();
    await expect(persistImportV2Preview(preview(), { createGestureFn: async () => "tx" })).rejects.toThrow();
    expect(await db.local_import_lines.count()).toBe(0);
  });
  it("detecta troca A → B → A enquanto captura a sessão", async () => {
    const original = db.local_ownership.get.bind(db.local_ownership);
    vi.spyOn(db.local_ownership, "get").mockImplementationOnce(async (...args) => {
      const owner = await original(...args); changeUser("user-b"); changeUser("user-a"); return owner;
    });
    await expect(persistImportV2Preview(preview(), { createGestureFn: async () => "tx" })).rejects.toThrow("IMPORT_SESSION_CHANGED");
    expect(await db.local_import_lines.count()).toBe(0);
  });
  it("bloqueia gravação e leitura com sessão ausente", async () => {
    auth.user = null;
    await expect(loadImportHistory("farm-a", "pastos")).rejects.toThrow("IMPORT_OWNERSHIP_REQUIRED");
    await expect(persistImportV2Preview(preview(), { createGestureFn: async () => "tx" })).rejects.toThrow("IMPORT_OWNERSHIP_REQUIRED");
  });
  it("não devolve histórico após troca de sessão durante leitura", async () => {
    vi.spyOn(db.queue_gestures, "where").mockReturnValueOnce({ equals: () => ({ toArray: async () => { changeUser("user-b"); return []; } }) } as never);
    await expect(loadImportHistory("farm-a", "pastos")).rejects.toThrow();
  });
  it("faz rollback dos metadados se o owner muda durante a transação local", async () => {
    const original = db.local_import_lines.get.bind(db.local_import_lines);
    vi.spyOn(db.local_import_lines, "get").mockImplementationOnce(async (...args) => {
      await db.local_ownership.put({ key: "local-session", owner_user_id: "user-b", updated_at: "now" });
      return original(...args);
    });
    await expect(persistImportV2Preview(preview(), { createGestureFn: async () => "tx" })).rejects.toThrow("IMPORT_OWNERSHIP_CHANGED");
    expect(await db.local_import_lines.count()).toBe(0);
    expect((await db.local_ownership.get("local-session"))?.owner_user_id).toBe("user-a");
  });
  it("faz rollback do gesto se a sessão muda durante a transação Dexie", async () => {
    const original = db.queue_gestures.add.bind(db.queue_gestures);
    vi.spyOn(db.queue_gestures, "add").mockImplementationOnce(async (...args) => {
      const id = await original(...args); changeUser("user-b"); return id;
    });
    await expect(persistImportV2Preview(preview())).rejects.toThrow();
    expect(await db.queue_gestures.count()).toBe(0);
    expect(await db.queue_ops.count()).toBe(0);
    expect(await db.state_pastos.where("fazenda_id").equals("farm-a").count()).toBe(0);
  });
  it("preserva primeiro chunk confirmado localmente e interrompe os demais após logout", async () => {
    const large = previewPastosImportV2({ entity: "pastos", fazendaId: "farm-a", importId: "i-many", rawText: ["nome;area_ha", ...Array.from({ length: 101 }, (_, i) => `P-${i};1`)].join("\n"), existing: { pastos: [] } });
    const writer: typeof createGesture = async (...args) => {
      const tx = await createGesture(...args); changeUser(null); return tx;
    };
    await expect(persistImportV2Preview(large, { createGestureFn: writer })).rejects.toThrow("IMPORT_SESSION_CHANGED");
    expect(await db.queue_gestures.count()).toBe(1);
    expect(await db.queue_ops.count()).toBe(100);
    expect(await db.state_pastos.where("fazenda_id").equals("farm-a").count()).toBe(100);
  });
  it("interrompe nova escrita ao mudar sessão durante criação de gesto", async () => {
    const writer = vi.fn(async () => { changeUser("user-b"); return "tx"; });
    await expect(persistImportV2Preview(preview(), { createGestureFn: writer })).rejects.toThrow();
    const rows = await db.local_import_lines.toArray();
    expect(rows.every((row) => row.local_status === "not_submitted")).toBe(true);
  });
});
