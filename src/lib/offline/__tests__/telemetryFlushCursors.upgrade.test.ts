/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { describe, expect, it } from "vitest";
import { LOCAL_OWNERSHIP_KEY, OfflineDB } from "../db";

describe("F24.5E1 — v32 to current schema preserves telemetry checkpoint", () => {
  it.each(["original-owner", null])("preserves all functional records and owner %s without fabricating ACK", async owner => {
    const name = `RebanhoSync-F24-5E1-${crypto.randomUUID()}`;
    const upgraded = new OfflineDB(name);
    // Stores added after v32 do not belong in the v32 fixture.
    const addedStores = ["telemetry_flush_cursors", "catalog_sanitario_produto_carencia_fontes_v2",
      "ops_sanitario_participacoes", "ops_sanitario_participacao_operacoes", "ops_sanitario_agenda_resultados",
      "ops_sanitario_continuidade_solicitacoes", "local_sanitario_participacoes",
      "catalog_sanitario_produto_class_links_v2", "local_animal_edit_drafts",
      "local_animal_edit_drafts_v2", "local_import_lines"];
    const stores = Object.fromEntries(upgraded.tables
      .filter(table => !addedStores.includes(table.name))
      .map(table => [table.name, [table.schema.primKey.src, ...table.schema.indexes.map(index => index.src)].join(", ")]));
    // v36 removed these indices; restore their historical v32 definitions.
    stores.catalog_sanitario_product_classes_v2 += ", automation_status";
    stores.catalog_sanitario_product_class_groups_v2 += ", automation_status";
    stores.catalog_sanitario_protocolo_itens_versions_v2 += ", allows_agenda_auto";
    const legacy = new Dexie(name);
    legacy.version(32).stores(stores);
    const time = "2026-10-07T10:00:00.000Z";
    const failure = { code: "RETRY_EXHAUSTED", cause_code: "NETWORK_FAILURE", observed_at: time, retry_count: 3 };
    const fixtures: Record<string, object[]> = {
      queue_gestures: [
        { client_tx_id: "pending-tx", fazenda_id: "farm-A", status: "PENDING", retry_count: 2, next_attempt_at: time, created_at: time, diagnostics: { client_op_ids: ["pending-op"] } },
        { client_tx_id: "error-tx", fazenda_id: "farm-B", status: "ERROR", retry_count: 3, created_at: time, diagnostics: { last_failure: failure } },
      ],
      queue_ops: [{ client_op_id: "pending-op", client_tx_id: "pending-tx", fazenda_id: "farm-A", table: "lotes", action: "INSERT", record: { id: "lot", fazenda_id: "farm-A" } }],
      queue_rejections: [{ id: 1, client_tx_id: "error-tx", fazenda_id: "farm-B", reason_code: "HTTP_403" }],
      sync_reconcile_obligations: [{ key: "farm-A:factual", fazenda_id: "farm-A", scope: "factual", generation_id: "original-generation", created_at: time, updated_at: time, diagnostics: { origins: [{ client_tx_id: "pending-tx", client_op_ids: ["pending-op"] }], last_error: { code: "NETWORK_FAILURE", message: "Falha de rede." } } }],
      metrics_events: [{ id: "original-metric", fazenda_id: "farm-A", event_name: "sync_error", created_at: time, payload: {} }],
      local_ownership: [{ key: LOCAL_OWNERSHIP_KEY, owner_user_id: owner, updated_at: time }],
      sync_pull_cursors: [{ key: "farm-A:animais", fazenda_id: "farm-A", table_name: "animais", updated_at: time }],
      state_lotes: [{ id: "lot", fazenda_id: "farm-A", nome: "pending local state" }],
    };
    const legacyKey = "rebanhosync:telemetry-flush:farm-A";
    const legacyCursor = JSON.stringify({ createdAt: time, idsAtCursor: ["original-metric"] });
    localStorage.setItem(legacyKey, legacyCursor);
    try {
      await legacy.open();
      expect(legacy.verno).toBe(32);
      expect(legacy.tables.map(table => table.name).sort()).toEqual(Object.keys(stores).sort());
      for (const [table, rows] of Object.entries(fixtures)) await legacy.table(table).bulkPut(rows);
      const snapshots = Object.fromEntries(await Promise.all(Object.keys(fixtures).map(async table => [table, await legacy.table(table).toArray()])));
      legacy.close();
      await upgraded.open();
      expect(upgraded.verno).toBe(42);
      expect(upgraded.tables.map(table => table.name).sort()).toEqual([...Object.keys(stores), ...addedStores].sort());
      for (const table of addedStores) expect(await upgraded.table(table).count()).toBe(0);
      expect(await upgraded.catalog_sanitario_produto_carencia_fontes_v2.count()).toBe(0);
      for (const [table, rows] of Object.entries(snapshots)) expect(await upgraded.table(table).toArray()).toEqual(rows);
      expect(await upgraded.telemetry_flush_cursors.count()).toBe(0);
      expect(localStorage.getItem(legacyKey)).toBe(legacyCursor);
      // Schema upgrade is additive and separate from authenticated, lazy legacy import.
      const checkpoint = { fazenda_id: "farm-A", created_at: time, ids_at_cursor: ["fixture-confirmed"], updated_at: time };
      await upgraded.telemetry_flush_cursors.put(checkpoint);
      upgraded.close();
      // Installed Dexie 4.3 tolerates reopening a higher-version additive schema.
      // This characterizes this library, not an invented downgrade mechanism.
      await legacy.open();
      for (const [table, rows] of Object.entries(snapshots)) expect(await legacy.table(table).toArray()).toEqual(rows);
      legacy.close();
      await upgraded.open();
      for (const [table, rows] of Object.entries(snapshots)) expect(await upgraded.table(table).toArray()).toEqual(rows);
      expect(await upgraded.telemetry_flush_cursors.get("farm-A")).toEqual(checkpoint);
    } finally {
      legacy.close();
      upgraded.close();
      await Dexie.delete(name);
      localStorage.removeItem(legacyKey);
    }
  });
});
