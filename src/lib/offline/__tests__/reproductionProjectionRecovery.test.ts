/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ farm: "farm", row: null as null | { id: string; fazenda_id: string; status: string; revision: number; client_tx_id: string; client_op_id: string; payload: { note: string; taxonomy_facts: { schema_version: number; prenhez_confirmada: boolean | null } } }, snapshot: null as null | { fazenda_id: string; animal: Record<string, unknown>; evento: Record<string, unknown>; detalhe: Record<string, unknown>; recibo: Record<string, unknown> | null }, user: "user" }));
vi.mock("@/lib/storage", () => ({ getActiveFarmId: () => mocks.farm }));
vi.mock("../farmAccess", () => ({ revalidateRecoveredFarmForSync: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase", () => ({ supabase: {
  auth: { getSession: vi.fn(async () => ({ data: { session: { user: { id: mocks.user } } }, error: null })), getUser: vi.fn(async () => ({ data: { user: { id: mocks.user } }, error: null })) },
  rpc: vi.fn(async () => ({ data: mocks.snapshot, error: null })),
  from: vi.fn(() => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.row, error: null }) }) }) }) })),
} }));

import { db, LOCAL_OWNERSHIP_KEY } from "../db";
import { rebaseRejectedBirthProjection } from "../reproductionProjectionRecovery";
import { retryRejectedOperation } from "../ops";
import { supabase } from "@/lib/supabase";

const farm = "farm", tx = "tx", birthOp = "birth-op", projectionOp = "projection-op", birth = "birth", cow = "cow";
const birthIdentity = { fazenda_id: farm, event_id: birth, client_op_id: birthOp, client_tx_id: tx };
const event = { id: birth, fazenda_id: farm, animal_id: cow, dominio: "reproducao", client_tx_id: tx, client_op_id: birthOp, occurred_at: "2026-05-01T15:00:00Z", payload: {} };
const detail = { evento_id: birth, fazenda_id: farm, tipo: "parto", client_tx_id: tx, payload: {} };
const basePayload = { note: "antes", taxonomy_facts: { schema_version: 1, prenhez_confirmada: true } };
const intendedPayload = { note: "antes", taxonomy_facts: { schema_version: 1, prenhez_confirmada: false, data_ultimo_parto: "2026-05-01" } };

beforeEach(async () => {
  vi.mocked(supabase.from).mockImplementation(() => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.row, error: null }) }) }) }) } as never));
  await db.open();
  await Promise.all([db.queue_ops.clear(), db.queue_gestures.clear(), db.state_animais.clear(), db.event_eventos.clear(), db.event_eventos_reproducao.clear(), db.local_ownership.clear()]);
  mocks.farm = farm; mocks.user = "user";
  await db.local_ownership.put({ key: LOCAL_OWNERSHIP_KEY, owner_user_id: "user", updated_at: "2026-01-01T00:00:00Z" });
  await db.event_eventos.put(event as never); await db.event_eventos_reproducao.put(detail as never);
  await db.state_animais.put({ id: cow, fazenda_id: farm, payload: { ...intendedPayload, later: "preservar" }, revision: 1 } as never);
  await db.queue_gestures.put({ client_tx_id: tx, fazenda_id: farm, client_id: "client", created_at: "2026-01-01T00:00:00Z", status: "REJECTED", operation_results: [{ op_id: birthOp, status: "APPLIED", matched: true, operation_identity: birthIdentity, canonical_result: { ...birthIdentity, status: "APPLIED" } }] } as never);
  await db.queue_ops.put({ client_op_id: projectionOp, client_tx_id: tx, table: "animais", action: "UPDATE", sync_state: "REJECTED", blocked_reason: "STATE_REVISION_CONFLICT", expected_revision: 1, reproduction_projection_event_id: birth, created_at: "2026-01-01T00:00:00Z", before_snapshot: { id: cow, fazenda_id: farm, revision: 1, payload: basePayload }, record: { id: cow, fazenda_id: farm, client_tx_id: tx, client_op_id: projectionOp, payload: intendedPayload } } as never);
  mocks.row = { id: cow, fazenda_id: farm, status: "ativo", revision: 2, client_tx_id: "other-tx", client_op_id: "other-op", payload: { ...basePayload, note: "remota" } };
  mocks.snapshot = { fazenda_id: farm, animal: { id: cow, fazenda_id: farm }, evento: event, detalhe: detail, recibo: { command: { fazenda_id: farm, client_tx_id: tx, client_op_id: birthOp, event, detail }, receipt: { ...birthIdentity, status: "APPLIED" } } };
});

describe("retomada da projeção do parto", () => {
  it("reconstrói a projeção superada a partir do histórico remoto completo", async () => {
    await db.queue_ops.update(projectionOp, { blocked_reason: "REPRODUCTION_PROJECTION_STALE" });
    mocks.row!.revision = 1;
    const later = { ...event, id: "later", client_tx_id: "later-tx", client_op_id: "later-op", occurred_at: "2026-06-01T15:00:00Z" };
    const laterDetail = { ...detail, evento_id: "later", tipo: "IA", payload: { schema_version: 1 } };
    const chain = (data: unknown) => {
      const query: Record<string, unknown> = {};
      for (const name of ["select", "eq", "is", "order", "range", "in"]) query[name] = () => query;
      query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data, error: null }));
      return query;
    };
    vi.mocked(supabase.from).mockImplementation((table: string) => table === "eventos"
      ? chain([event, later]) as never : table === "eventos_reproducao" ? chain([detail, laterDetail]) as never
      : ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.row, error: null }) }) }) }) } as never));
    await rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never);
    expect(await db.queue_ops.get(projectionOp)).toMatchObject({ sync_state: "PENDING", record: { payload: {
      __reproduction_history_ids: ["birth", "later"], taxonomy_facts: { data_ultimo_parto: "2026-05-01" },
    } } });
    expect((await db.state_animais.get(cow))?.payload).toMatchObject({ later: "preservar" });
  });
  it("espera outros manejos locais antes de reconstruir o histórico remoto", async () => {
    await db.queue_ops.update(projectionOp, { blocked_reason: "REPRODUCTION_PROJECTION_STALE" });
    mocks.row!.revision = 1;
    await db.queue_ops.put({ client_op_id: "pending-other", client_tx_id: "other-tx", table: "reproduction_v1", action: "INSERT", sync_state: "PENDING", record: { fazenda_id: farm, event: { animal_id: cow } } } as never);
    await expect(rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never)).rejects.toThrow("REPRODUCTION_PROJECTION_PENDING_HISTORY");
    expect((await db.queue_ops.get(projectionOp))?.sync_state).toBe("REJECTED");
  });
  it("reconhece confirmação perdida sem comparar o marcador transitório", async () => {
    const op = (await db.queue_ops.get(projectionOp))!;
    await db.queue_ops.update(projectionOp, { record: { ...op.record, payload: { ...intendedPayload, __reproduction_history_ids: [birth] } } });
    mocks.row!.client_op_id = projectionOp; mocks.row!.client_tx_id = tx; mocks.row!.payload = intendedPayload;
    await rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never);
    expect((await db.queue_ops.get(projectionOp))?.sync_state).toBe("PENDING");
  });
  it("preserva edição local e combina alteração remota independente com revisão observada", async () => {
    await retryRejectedOperation({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never);
    const queued = await db.queue_ops.get(projectionOp);
    expect(queued).toMatchObject({ sync_state: "PENDING", expected_revision: 2, record: { payload: { note: "remota", taxonomy_facts: { prenhez_confirmada: false, data_ultimo_parto: "2026-05-01" } } } });
    expect((await db.state_animais.get(cow))?.payload).toMatchObject({ later: "preservar" });
  });
  it("recusa alterações concorrentes no mesmo fato", async () => {
    mocks.row!.payload.taxonomy_facts = { schema_version: 1, prenhez_confirmada: null };
    await expect(rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never)).rejects.toThrow("REPRODUCTION_PROJECTION_FIELD_CONFLICT");
    expect((await db.queue_ops.get(projectionOp))?.sync_state).toBe("REJECTED");
  });
  it("preserva o comando se não puder provar que a tentativa anterior não foi aplicada", async () => {
    mocks.row!.revision = 3;
    await expect(rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never)).rejects.toThrow("REPRODUCTION_PROJECTION_COMMIT_UNKNOWN");
    expect((await db.queue_ops.get(projectionOp))?.sync_state).toBe("REJECTED");
  });
  it("não reenvia sem recibo remoto do parto", async () => {
    mocks.snapshot!.recibo = null;
    await expect(rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never)).rejects.toThrow("REPRODUCTION_PROJECTION_BIRTH_UNVERIFIED");
    expect((await db.queue_ops.get(projectionOp))?.sync_state).toBe("REJECTED");
  });
  it("reproduz a confirmação já aplicada sem alterar o comando", async () => {
    mocks.row!.client_op_id = projectionOp; mocks.row!.client_tx_id = tx; mocks.row!.payload = intendedPayload;
    await rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never);
    expect(await db.queue_ops.get(projectionOp)).toMatchObject({ sync_state: "PENDING", expected_revision: 1, record: { payload: intendedPayload } });
  });
  it("não cruza fazendas nem reenvia após troca de contexto", async () => {
    mocks.row!.fazenda_id = "other";
    await expect(rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never)).rejects.toThrow("REPRODUCTION_PROJECTION_REMOTE_UNAVAILABLE");
    mocks.farm = "other";
    await expect(rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never)).rejects.toThrow("REPRODUCTION_PROJECTION_CONTEXT_CHANGED");
    expect((await db.queue_ops.get(projectionOp))?.sync_state).toBe("REJECTED");
  });
  it("não sobrescreve operação alterada durante a leitura remota", async () => {
    vi.mocked(supabase.rpc).mockImplementationOnce(async () => {
      await db.queue_ops.update(projectionOp, { record: { id: cow, fazenda_id: farm, payload: { nova: "alteração" } } });
      return { data: mocks.snapshot, error: null } as never;
    });
    await expect(rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never)).rejects.toThrow("REPRODUCTION_PROJECTION_CONTEXT_CHANGED");
    expect((await db.queue_ops.get(projectionOp))?.record.payload).toEqual({ nova: "alteração" });
  });
  it("interrompe se a fazenda mudar durante a leitura remota", async () => {
    vi.mocked(supabase.rpc).mockImplementationOnce(async () => { mocks.farm = "other"; return { data: mocks.snapshot, error: null } as never; });
    await expect(rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never)).rejects.toThrow("REPRODUCTION_PROJECTION_CONTEXT_CHANGED");
    expect((await db.queue_ops.get(projectionOp))?.sync_state).toBe("REJECTED");
  });
  it("preserva a remoção da previsão de parto ao combinar campo remoto independente", async () => {
    const before = { ...basePayload, taxonomy_facts: { ...basePayload.taxonomy_facts, data_prevista_parto: "2026-05-01" } };
    const op = (await db.queue_ops.get(projectionOp))!;
    await db.queue_ops.update(projectionOp, { before_snapshot: { ...op.before_snapshot, payload: before } });
    mocks.row!.payload = { note: "remota", taxonomy_facts: { ...before.taxonomy_facts } };
    await rebaseRejectedBirthProjection({ client_op_id: projectionOp, client_tx_id: tx, fazenda_id: farm } as never);
    const facts = (await db.queue_ops.get(projectionOp))?.record.payload.taxonomy_facts;
    expect(facts).not.toHaveProperty("data_prevista_parto");
    expect(facts).toMatchObject({ prenhez_confirmada: false, data_ultimo_parto: "2026-05-01" });
  });
});
