/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/offline/db";
import type { Lote } from "@/lib/offline/types";
const auth = vi.hoisted(() => ({ farm: "A" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ activeFarmId: auth.farm }) }));
import { useLotes } from "../useLotes";

describe("useLotes e troca de fazenda", () => {
  afterEach(async () => { await db.state_lotes.clear(); auth.farm = "A"; });
  it("não expõe lote da fazenda anterior enquanto a próxima consulta carrega", async () => {
    await db.state_lotes.bulkPut([
      { id: "a", fazenda_id: "A", nome: "Lote A", deleted_at: null } as Lote,
      { id: "b", fazenda_id: "B", nome: "Lote B", deleted_at: null } as Lote,
    ]);
    const { result, rerender } = renderHook(() => useLotes());
    await waitFor(() => expect(result.current?.map((item) => item.nome)).toEqual(["Lote A"]));
    auth.farm = "B";
    rerender();
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current?.map((item) => item.nome)).toEqual(["Lote B"]));
  });
});
