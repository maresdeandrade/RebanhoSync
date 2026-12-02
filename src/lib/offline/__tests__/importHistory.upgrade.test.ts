/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { describe, expect, it } from "vitest";
import { OfflineDB } from "../db";

describe("histórico local de importação", () => {
  it("adiciona a store v42 preservando dados e operações da versão anterior", async () => {
    const name = `import-upgrade-${crypto.randomUUID()}`;
    const old = new Dexie(name);
    old.version(41).stores({ state_animais: "id, fazenda_id", queue_ops: "client_op_id, client_tx_id", queue_gestures: "client_tx_id, fazenda_id, status" });
    await old.table("state_animais").put({ id: "a", fazenda_id: "f", identificacao: "A" });
    await old.table("queue_ops").put({ client_op_id: "op", client_tx_id: "tx", record: { id: "a" } });
    await old.table("queue_gestures").put({ client_tx_id: "tx", fazenda_id: "f", status: "PENDING" });
    old.close();
    const upgraded = new OfflineDB(name);
    await upgraded.open();
    expect(await upgraded.state_animais.get("a")).toMatchObject({ identificacao: "A" });
    expect(await upgraded.queue_ops.get("op")).toMatchObject({ client_tx_id: "tx" });
    expect(await upgraded.queue_gestures.get("tx")).toMatchObject({ status: "PENDING" });
    expect(await upgraded.local_import_lines.count()).toBe(0);
    await upgraded.delete();
  });
});
