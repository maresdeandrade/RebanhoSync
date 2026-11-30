/** @vitest-environment jsdom */
import { describe, expect, it, vi, beforeEach, type Mock } from "vitest";
import { pullDataForFarm } from "../pull";
// Import the modules being mocked to access the spies
import { supabase } from "@/lib/supabase";
import { db } from "../db";

// Mock Supabase
vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: vi.fn(),
  },
}));

// Mock DB
vi.mock("../db", () => {
  return {
    db: {
      tables: [{ name: "state_animais" }, { name: "state_pastos" }],
      queue_ops: { toArray: vi.fn(async () => []) },
      queue_gestures: { toArray: vi.fn(async () => []) },
      table: vi.fn(),
      transaction: vi.fn(),
    },
  };
});

describe("pullDataForFarm", () => {
  const mockFrom = supabase.from as unknown as Mock;
  const mockEq = vi.fn();
  const mockSelect = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockReturnValue({ select: mockSelect });
    mockSelect.mockReturnValue({ eq: mockEq });
  });

  it("aborts immediately if any table fetch fails", async () => {
    mockEq
      .mockResolvedValueOnce({ data: [{ id: 1 }], error: null }) // first call success
      .mockResolvedValueOnce({
        data: null,
        error: { message: "Network Error" },
      }); // second call failure

    const remoteTables = ["animais", "pastos"];
    const fazendaId = "fazenda-1";

    await expect(
      pullDataForFarm(fazendaId, remoteTables),
    ).rejects.toMatchObject({
      message: "Network Error",
    });

    expect(mockFrom).toHaveBeenCalledTimes(2);
    expect(mockFrom).toHaveBeenCalledWith("animais");
    expect(mockFrom).toHaveBeenCalledWith("pastos");

    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("proceeds to transaction if all fetches succeed", async () => {
    mockEq.mockResolvedValue({ data: [{ id: 1 }], error: null });

    const remoteTables = ["animais", "pastos"];
    const fazendaId = "fazenda-1";
    const storeNameAnimais = "state_animais";
    const storeNamePastos = "state_pastos";

    (db.transaction as unknown as Mock).mockImplementation(
      async (
        _mode: string,
        _tables: string[],
        callback: () => Promise<void>,
      ) => {
        await callback();
      },
    );

    const mockStore = {
      schema: { primKey: { keyPath: "id" } },
      clear: vi.fn(),
      filter: vi.fn((_predicate: (row: unknown) => boolean) => ({
        delete: vi.fn(),
      })),
      bulkPut: vi.fn(),
    };
    (db.table as unknown as Mock).mockReturnValue(mockStore);

    await pullDataForFarm(fazendaId, remoteTables, { mode: "replace" });

    expect(db.transaction).toHaveBeenCalledWith(
      "rw",
      [storeNameAnimais, storeNamePastos, "queue_ops", "queue_gestures"],
      expect.any(Function),
    );

    expect(db.table).toHaveBeenCalledWith(storeNameAnimais);
    expect(db.table).toHaveBeenCalledWith(storeNamePastos);
    expect(mockStore.clear).not.toHaveBeenCalled();
    expect(mockStore.filter).toHaveBeenCalledTimes(2);
    const predicate = mockStore.filter.mock.calls[0][0] as (
      row: unknown,
    ) => boolean;
    expect(predicate({ id: "other-farm", fazenda_id: "fazenda-2" })).toBe(
      false,
    );
    expect(predicate({ id: "same-farm", fazenda_id: fazendaId })).toBe(true);
    expect(mockStore.bulkPut).toHaveBeenCalledTimes(2);
  });

  it("filters out invalid tables and logs warning", async () => {
    mockEq.mockResolvedValue({ data: [], error: null });

    const remoteTables = ["animais", "invalid_table"];
    const fazendaId = "fazenda-1";

    // db.tables mocked above has only state_animais and state_pastos
    // invalid_table maps to itself which is not in mocked db.tables

    (db.transaction as unknown as Mock).mockImplementation(
      async (
        _mode: string,
        _tables: string[],
        callback: () => Promise<void>,
      ) => {
        await callback();
      },
    );

    const mockStore = {
      clear: vi.fn(),
      bulkPut: vi.fn(),
      filter: vi.fn(() => ({ delete: vi.fn() })),
    };
    (db.table as unknown as Mock).mockReturnValue(mockStore);

    await pullDataForFarm(fazendaId, remoteTables);

    expect(db.transaction).toHaveBeenCalledWith(
      "rw",
      ["state_animais", "queue_ops", "queue_gestures"],
      expect.any(Function),
    );
  });
});
