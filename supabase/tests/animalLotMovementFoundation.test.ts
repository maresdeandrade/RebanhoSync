import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";

const connectionString = process.env.REBANHOSYNC_TEST_DB_URL;
function isDisposableMovementDatabase() {
  if (
    process.env.REBANHOSYNC_MOVEMENT_DISPOSABLE_DB !== "1" ||
    !connectionString
  )
    return false;
  try {
    const target = new URL(connectionString);
    return (
      ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) &&
      target.pathname.startsWith("/f24_movement_")
    );
  } catch {
    return false;
  }
}
const describeDatabase = isDisposableMovementDatabase()
  ? describe.sequential
  : describe.skip;
type Command = Record<string, unknown>;
type Receipt = Record<string, unknown> & {
  status: string;
  command_digest: string;
};
const farm = crypto.randomUUID();
const otherFarm = crypto.randomUUID();
const user = crypto.randomUUID();
const outsider = crypto.randomUUID();
const lots = Array.from({ length: 4 }, () => crypto.randomUUID());
const otherLot = crypto.randomUUID();
let admin: Client;
let member: Client;

async function actorClient(actor = user, role = "authenticated") {
  // Real API session principal, not a postgres session that can SET ROLE to the executor.
  const actorUrl = new URL(connectionString!);
  actorUrl.username = "authenticator";
  const client = new Client({ connectionString: actorUrl.href });
  await client.connect();
  await client.query("select set_config('request.jwt.claim.sub',$1,false)", [
    actor,
  ]);
  await client.query("set statement_timeout='10s'");
  if (role === "authenticated") await client.query("set role authenticated");
  else await client.query("set role service_role");
  return client;
}

async function animal() {
  const id = crypto.randomUUID();
  await admin.query(
    "insert into public.animais(id,fazenda_id,identificacao,sexo,lote_id) values ($1::uuid,$2,$1::uuid::text,'F',$3)",
    [id, farm, lots[0]],
  );
  return id;
}

function command(animalId: string, overrides: Command = {}): Command {
  return {
    contract_version: 1,
    fazenda_id: farm,
    subject_type: "animal",
    subject_id: animalId,
    event_id: crypto.randomUUID(),
    client_op_id: crypto.randomUUID(),
    client_tx_id: crypto.randomUUID(),
    movement_mode: "operational",
    from_lote_id: lots[0],
    to_lote_id: lots[1],
    occurred_at: "2026-10-01T12:00:00.000Z",
    movement_base: {
      kind: "snapshot",
      movement_version: "0",
      head_event_id: null,
    },
    ...overrides,
  };
}

async function apply(input: Command, client = member): Promise<Receipt> {
  const result = await client.query<{ receipt: Receipt }>(
    "select public.apply_animal_lot_movement_v1($1::jsonb) as receipt",
    [JSON.stringify(input)],
  );
  return result.rows[0]!.receipt;
}

async function current(id: string) {
  return (
    await admin.query(
      "select lote_id,status,deleted_at,movement_version,movement_head_event_id,revision,nome from public.animais where id=$1",
      [id],
    )
  ).rows[0];
}

async function facts(input: Command, count: number) {
  for (const [table, key] of [
    ["eventos", "id"],
    ["eventos_movimentacao", "evento_id"],
    ["animal_lot_movement_receipts", "event_id"],
  ]) {
    expect(
      (
        await admin.query(
          `select count(*)::int as n from public.${table} where ${key}=$1`,
          [input.event_id],
        )
      ).rows[0].n,
    ).toBe(count);
  }
}

function after(parent: Command, digest: string) {
  return {
    kind: "after_movement",
    event_id: parent.event_id,
    command_digest: digest,
  };
}

describeDatabase("F24.4E2.1A Animal→Lote real PostgreSQL foundation", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (
      process.env.REBANHOSYNC_MOVEMENT_DISPOSABLE_DB !== "1" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
      !target.pathname.startsWith("/f24_movement_")
    ) {
      throw new Error(
        "Use validate-movement-server-foundation.mjs: isolated local database required",
      );
    }
    admin = new Client({ connectionString });
    await admin.connect();
    await admin.query(
      "insert into auth.users(id,email) values ($1::uuid,$1::uuid::text||'@movement.invalid'),($2::uuid,$2::uuid::text||'@movement.invalid')",
      [user, outsider],
    );
    await admin.query(
      "insert into public.fazendas(id,nome) values ($1,'Movement A'),($2,'Movement B')",
      [farm, otherFarm],
    );
    // Operational cowboy is authorized, without the lot-manager UPDATE policy.
    await admin.query(
      "insert into public.user_fazendas(user_id,fazenda_id,role) values ($1,$2,'cowboy')",
      [user, farm],
    );
    for (const id of lots)
      await admin.query(
        "insert into public.lotes(id,fazenda_id,nome) values ($1::uuid,$2,$1::uuid::text)",
        [id, farm],
      );
    await admin.query(
      "insert into public.lotes(id,fazenda_id,nome) values ($1,$2,'Other farm')",
      [otherLot, otherFarm],
    );
    member = await actorClient();
  });

  afterAll(async () => {
    // Facts/receipts are intentionally not deleted. The runner disposes the entire named DB.
    await member?.end();
    await admin?.end();
  });

  it("bloqueia evento genérico antes do UPDATE de lote não autorizado", async () => {
    const pasture = crypto.randomUUID();
    const event = crypto.randomUUID();
    const lot = crypto.randomUUID();
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Partial pasture')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Partial lot')", [lot, farm]);
    await expect(member.query("insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id) values($1,$2,'movimentacao',now(),$3)", [event, farm, lot])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
    const update = await member.query("update public.lotes set pasto_id=$1 where id=$2 and fazenda_id=$3 returning id", [pasture, lot, farm]);
    expect(update.rowCount).toBe(0);
    expect((await admin.query("select pasto_id from public.lotes where id=$1", [lot])).rows[0].pasto_id).toBeNull();
    expect((await admin.query("select count(*)::int n from public.eventos_movimentacao where evento_id=$1", [event])).rows[0].n).toBe(0);
  });

  it("impede writer genérico de alterar pasto de lote sem afetar edição cadastral", async () => {
    const actor = crypto.randomUUID(), pasture = crypto.randomUUID(), lot = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Destination')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Lot')", [lot, farm]);
    const owner = await actorClient(actor);
    try {
      await expect(owner.query("update public.lotes set pasto_id=$1 where id=$2", [pasture, lot])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
      expect((await owner.query("update public.lotes set nome='Renamed' where id=$1 returning nome", [lot])).rows[0].nome).toBe("Renamed");
    } finally { await owner.end(); }
  });

  it("impede inclusão genérica do fato identificado como lote-pasto", async () => {
    const lot = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Guarded lot')", [lot, farm]);
    await expect(member.query("insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id,payload) values($1,$2,'movimentacao',now(),$3,$4::jsonb)", [event, farm, lot, JSON.stringify({ tipo_movimentacao: "lote_pasto" })])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
    expect((await admin.query("select count(*)::int n from public.eventos where id=$1", [event])).rows[0].n).toBe(0);
  });

  it("impede evento genérico de movimentação de lote sem discriminador", async () => {
    const lot = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Guarded lot')", [lot, farm]);
    await expect(member.query("insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id) values($1,$2,'movimentacao',now(),$3)", [event, farm, lot])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
  });

  it("impede fato genérico de movimentação sem sujeito antes de gravar detalhe", async () => {
    await expect(member.query("insert into public.eventos(id,fazenda_id,dominio,occurred_at) values($1,$2,'movimentacao',now())", [crypto.randomUUID(), farm])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
  });

  it("bloqueia detalhe estrutural lote-pasto sem depender do payload", async () => {
    const lot = crypto.randomUUID(), pasture = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Pasture')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Lot')", [lot, farm]);
    await admin.query("insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id) values($1,$2,'movimentacao',now(),$3)", [event, farm, lot]);
    await expect(member.query("insert into public.eventos_movimentacao(evento_id,fazenda_id,from_lote_id,to_lote_id,to_pasto_id) values($1,$2,$3,$3,$4)", [event, farm, lot, pasture])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
  });

  it("bloqueia detalhe lote-pasto mesmo quando o evento omite lote_id", async () => {
    const lot = crypto.randomUUID(), pasture = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Pasture')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Lot')", [lot, farm]);
    await admin.query("insert into public.eventos(id,fazenda_id,dominio,occurred_at) values($1,$2,'movimentacao',now())", [event, farm]);
    await expect(member.query("insert into public.eventos_movimentacao(evento_id,fazenda_id,from_lote_id,to_lote_id,to_pasto_id) values($1,$2,$3,$3,$4)", [event, farm, lot, pasture])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
  });

  it("preserva complemento histórico vinculado sem permitir mudar os vínculos factuais", async () => {
    const lot = crypto.randomUUID(), origin = crypto.randomUUID(), destination = crypto.randomUUID(), original = crypto.randomUUID(), correction = crypto.randomUUID(), invalid = crypto.randomUUID();
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$3,'Origin'),($2,$3,'Destination')", [origin, destination, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Lot')", [lot, farm]);
    await admin.query("insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id) values($1,$2,'movimentacao',now(),$3)", [original, farm, lot]);
    await admin.query("insert into public.eventos_movimentacao(evento_id,fazenda_id,from_lote_id,to_lote_id,from_pasto_id,to_pasto_id) values($1,$2,$3,$3,$4,$5)", [original, farm, lot, origin, destination]);
    for (const id of [correction, invalid]) await member.query("insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id,corrige_evento_id) values($1,$2,'movimentacao',now(),$3,$4)", [id, farm, lot, original]);
    await member.query("insert into public.eventos_movimentacao(evento_id,fazenda_id,from_lote_id,to_lote_id,from_pasto_id,to_pasto_id) values($1,$2,$3,$3,$4,$5)", [correction, farm, lot, origin, destination]);
    await expect(member.query("insert into public.eventos_movimentacao(evento_id,fazenda_id,from_lote_id,to_lote_id,from_pasto_id,to_pasto_id) values($1,$2,$3,$3,$4,$5)", [invalid, farm, lot, destination, origin])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
  });

  it("bloqueia inserção e atualização genéricas de ocupação de lote", async () => {
    const actor = crypto.randomUUID(), lot = crypto.randomUUID(), pasture = crypto.randomUUID(), occupation = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Pasture')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Lot')", [lot, farm]);
    const owner = await actorClient(actor);
    try {
      await expect(owner.query("insert into public.pasto_ocupacoes(fazenda_id,pasto_id,lote_id,entrada_em) values($1,$2,$3,now())", [farm, pasture, lot])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
      await admin.query("insert into public.pasto_ocupacoes(id,fazenda_id,pasto_id,lote_id,entrada_em) values($1,$2,$3,$4,now())", [occupation, farm, pasture, lot]);
      await expect(owner.query("update public.pasto_ocupacoes set status='fechada',saida_em=now() where id=$1", [occupation])).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
    } finally { await owner.end(); }
  });

  it("movimenta lote e pasto em uma transação com identidade reproduzível", async () => {
    const actor = crypto.randomUUID(), pasture = crypto.randomUUID(), lot = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Destination')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Atomic lot')", [lot, farm]);
    const operator = await actorClient(actor);
    const command = { fazenda_id: farm, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, expected_version: "0", event_id: crypto.randomUUID(), client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), occurred_at: "2026-10-01T12:00:00Z" };
    try {
      const call = async (value = command) => (await operator.query("select public.apply_lot_pasture_movement_v1($1::jsonb) as result", [JSON.stringify(value)])).rows[0].result;
      const denied = (await member.query("select public.apply_lot_pasture_movement_v1($1::jsonb) as result", [JSON.stringify(command)])).rows[0].result;
      expect(denied.status).toBe("REJECTED");
      const outsiderClient = await actorClient(outsider);
      try {
        const outsiderResult = (await outsiderClient.query("select public.apply_lot_pasture_movement_v1($1::jsonb) as result", [JSON.stringify(command)])).rows[0].result;
        expect(outsiderResult.status).toBe("REJECTED");
      } finally { await outsiderClient.end(); }
      await expect(operator.query("insert into public.lot_pasture_movement_receipts(fazenda_id,event_id,client_op_id,client_tx_id,command,receipt) values($1,$2,$3,$4,'{}','{}')", [farm, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()])).rejects.toThrow();
      expect((await call()).status).toBe("STATE_APPLIED");
      expect((await call()).replayed).toBe(true);
      expect((await call({ ...command, to_pasto_id: null })).status).toBe("CONFLICT");
      expect((await admin.query("select pasto_id from public.lotes where id=$1", [lot])).rows[0].pasto_id).toBe(pasture);
      expect((await admin.query("select count(*)::int n from public.eventos_movimentacao where evento_id=$1", [command.event_id])).rows[0].n).toBe(1);
      expect((await admin.query("select count(*)::int n from public.pasto_ocupacoes where lote_id=$1 and status='aberta'", [lot])).rows[0].n).toBe(1);
      const snapshot = (await operator.query("select public.lot_pasture_reconciliation_snapshot_v1($1,$2,$3) as result", [farm, lot, command.event_id])).rows[0].result;
      expect(snapshot.lote.pasto_id).toBe(pasture);
      expect(snapshot.ocupacoes).toHaveLength(1);
      expect(snapshot.evento.id).toBe(command.event_id);
      expect(snapshot.detalhe.evento_id).toBe(command.event_id);
      expect(snapshot.recibo.receipt.status).toBe("STATE_APPLIED");
      const deniedSnapshot = (await member.query("select public.lot_pasture_reconciliation_snapshot_v1($1,$2,$3) as result", [farm, lot, command.event_id])).rows[0].result;
      expect(deniedSnapshot.lote.pasto_id).toBe(pasture);
      expect(deniedSnapshot.recibo).toBeNull();
      const outsideReader = await actorClient(outsider);
      try {
        expect((await outsideReader.query("select public.lot_pasture_reconciliation_snapshot_v1($1,$2,$3) as result", [farm, lot, command.event_id])).rows[0].result).toBeNull();
      } finally { await outsideReader.end(); }
    } finally { await operator.end(); }
  });

  it("reverte fato, detalhe e projeção se a gravação do recibo falhar", async () => {
    const actor = crypto.randomUUID(), pasture = crypto.randomUUID(), lot = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Fault pasture')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Fault lot')", [lot, farm]);
    await admin.query("create function public.j10_test_receipt_fault() returns trigger language plpgsql as $$ begin raise exception 'injected receipt fault'; end $$");
    await admin.query("create trigger j10_test_receipt_fault before insert on public.lot_pasture_movement_receipts for each row execute function public.j10_test_receipt_fault()");
    const operator = await actorClient(actor);
    try {
      const command = { fazenda_id: farm, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, expected_version: "0", event_id: event, client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), occurred_at: "2026-10-01T12:00:00Z" };
      await expect(operator.query("select public.apply_lot_pasture_movement_v1($1::jsonb)", [JSON.stringify(command)])).rejects.toThrow();
      expect((await admin.query("select pasto_id from public.lotes where id=$1", [lot])).rows[0].pasto_id).toBeNull();
      expect((await admin.query("select count(*)::int n from public.eventos where id=$1", [event])).rows[0].n).toBe(0);
      expect((await admin.query("select count(*)::int n from public.pasto_ocupacoes where lote_id=$1", [lot])).rows[0].n).toBe(0);
    } finally {
      await operator.end();
      await admin.query("drop trigger j10_test_receipt_fault on public.lot_pasture_movement_receipts");
      await admin.query("drop function public.j10_test_receipt_fault()");
    }
  });

  it("serializa destinos concorrentes e preserva ambos os fatos declarados", async () => {
    const actor = crypto.randomUUID(), lot = crypto.randomUUID(), p1 = crypto.randomUUID(), p2 = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$3,'One'),($2,$3,'Two')", [p1, p2, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Concurrent lot')", [lot, farm]);
    const a = await actorClient(actor), b = await actorClient(actor);
    const make = (destination: string) => ({ fazenda_id: farm, lote_id: lot, from_pasto_id: null, to_pasto_id: destination, expected_version: "0", event_id: crypto.randomUUID(), client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), occurred_at: "2026-10-01T12:00:00Z" });
    const first = make(p1), second = make(p2);
    try {
      const call = async (client: Client, value: object) => (await client.query("select public.apply_lot_pasture_movement_v1($1::jsonb) as result", [JSON.stringify(value)])).rows[0].result;
      const outcomes = await Promise.all([call(a, first), call(b, second)]);
      expect(outcomes.map(item => item.status).sort()).toEqual(["PROJECTION_CONFLICT", "STATE_APPLIED"]);
      expect((await admin.query("select count(*)::int n from public.eventos where id=any($1::uuid[])", [[first.event_id, second.event_id]])).rows[0].n).toBe(2);
      expect((await admin.query("select count(*)::int n from public.pasto_ocupacoes where lote_id=$1 and status='aberta'", [lot])).rows[0].n).toBe(1);
    } finally { await a.end(); await b.end(); }
  });

  it("snapshot não mistura fato não confirmado com a projeção anterior", async () => {
    const actor = crypto.randomUUID(), lot = crypto.randomUUID(), pasture = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Snapshot pasture')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Snapshot lot')", [lot, farm]);
    const writer = await actorClient(actor), reader = await actorClient(actor);
    const command = { fazenda_id: farm, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, expected_version: "0", event_id: event, client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), occurred_at: "2026-10-01T12:00:00Z" };
    try {
      await writer.query("begin");
      await writer.query("select public.apply_lot_pasture_movement_v1($1::jsonb)", [JSON.stringify(command)]);
      const snapshot = async () => (await reader.query("select public.lot_pasture_reconciliation_snapshot_v1($1,$2,$3) as result", [farm, lot, event])).rows[0].result;
      const before = await snapshot();
      expect(before.lote.pasto_id).toBeNull(); expect(before.evento).toBeNull(); expect(before.recibo).toBeNull(); expect(before.ocupacoes).toHaveLength(0);
      await writer.query("commit");
      const after = await snapshot();
      expect(after.lote.pasto_id).toBe(pasture); expect(after.evento.id).toBe(event); expect(after.recibo.receipt.status).toBe("STATE_APPLIED"); expect(after.ocupacoes).toHaveLength(1);
    } finally { await writer.end(); await reader.end(); }
  });

  it("captura lote e ocupação atual na mesma leitura mesmo durante movimento concorrente", async () => {
    const actor = crypto.randomUUID(), pasture = crypto.randomUUID(), lot = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Snapshot pasture')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Snapshot lot')", [lot, farm]);
    const writer = await actorClient(actor), reader = await actorClient(actor);
    const input = { fazenda_id: farm, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, expected_version: "0", event_id: event, client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), occurred_at: "2026-10-01T12:00:00Z" };
    try {
      await writer.query("begin");
      await writer.query("select public.apply_lot_pasture_movement_v1($1::jsonb)", [JSON.stringify(input)]);
      const read = async () => (await reader.query("select public.lot_pasture_current_snapshot_v1($1) as result", [farm])).rows[0].result;
      const before = await read();
      expect(before.lotes.find((row: { id: string }) => row.id === lot).pasto_id).toBeNull();
      expect(before.ocupacoes.filter((row: { lote_id: string }) => row.lote_id === lot)).toHaveLength(0);
      await writer.query("commit");
      const after = await read();
      expect(after.lotes.find((row: { id: string }) => row.id === lot).pasto_id).toBe(pasture);
      expect(after.ocupacoes.filter((row: { lote_id: string }) => row.lote_id === lot)).toHaveLength(1);
    } finally { await writer.end(); await reader.end(); }
  });

  it("não permite tombstone nem alteração de fato confirmado do contrato de lote-pasto", async () => {
    const actor = crypto.randomUUID(), pasture = crypto.randomUUID(), lot = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Pasture')", [pasture, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome) values($1,$2,'Lot')", [lot, farm]);
    const owner = await actorClient(actor), service = await actorClient(actor, "service_role");
    const input = { fazenda_id: farm, lote_id: lot, from_pasto_id: null, to_pasto_id: pasture, expected_version: "0", event_id: event, client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), occurred_at: "2026-10-01T12:00:00Z" };
    try {
      expect((await owner.query("select public.apply_lot_pasture_movement_v1($1::jsonb) as result", [JSON.stringify(input)])).rows[0].result.status).toBe("STATE_APPLIED");
      await expect(owner.query("update public.eventos set deleted_at=now() where id=$1", [event])).rejects.toMatchObject({ code: "42501" });
      await expect(service.query("delete from public.eventos_movimentacao where evento_id=$1", [event])).rejects.toMatchObject({ code: "42501" });
      await expect(service.query("delete from public.eventos where id=$1", [event])).rejects.toMatchObject({ code: "42501" });
    } finally { await owner.end(); await service.end(); }
  });

  it("preserva o fato e classifica conflito quando a data antecede a entrada da ocupação", async () => {
    const actor = crypto.randomUUID(), origin = crypto.randomUUID(), destination = crypto.randomUUID(), lot = crypto.randomUUID(), event = crypto.randomUUID();
    await admin.query("insert into auth.users(id,email) values($1,$2)", [actor, `${actor}@movement.invalid`]);
    await admin.query("insert into public.user_fazendas(user_id,fazenda_id,role) values($1,$2,'owner')", [actor, farm]);
    await admin.query("insert into public.pastos(id,fazenda_id,nome) values($1,$3,'Origin'),($2,$3,'Destination')", [origin, destination, farm]);
    await admin.query("insert into public.lotes(id,fazenda_id,nome,pasto_id) values($1,$2,'Lot',$3)", [lot, farm, origin]);
    await admin.query("insert into public.pasto_ocupacoes(fazenda_id,lote_id,pasto_id,entrada_em) values($1,$2,$3,'2026-10-02T12:00:00Z')", [farm, lot, origin]);
    const owner = await actorClient(actor);
    try {
      const input = { fazenda_id: farm, lote_id: lot, from_pasto_id: origin, to_pasto_id: destination, expected_version: "0", event_id: event, client_op_id: crypto.randomUUID(), client_tx_id: crypto.randomUUID(), occurred_at: "2026-10-01T12:00:00Z" };
      const result = (await owner.query("select public.apply_lot_pasture_movement_v1($1::jsonb) as result", [JSON.stringify(input)])).rows[0].result;
      expect(result.status).toBe("PROJECTION_CONFLICT");
      expect((await admin.query("select pasto_id from public.lotes where id=$1", [lot])).rows[0].pasto_id).toBe(origin);
      expect((await admin.query("select count(*)::int n from public.eventos where id=$1", [event])).rows[0].n).toBe(1);
    } finally { await owner.end(); }
  });

  it("factual subject guard blocks generic lot-pasture endpoints, removal and animal details", async () => {
    const pastures = [crypto.randomUUID(), crypto.randomUUID()];
    await admin.query(
      "insert into public.pastos(id,fazenda_id,nome) values($1,$2,'Boundary A'),($3,$2,'Boundary B')",
      [pastures[0], farm, pastures[1]],
    );
    for (const destination of [pastures[1], null]) {
      const event = crypto.randomUUID();
      await admin.query(
        "insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id) values($1,$2,'movimentacao',now(),$3)",
        [event, farm, lots[0]],
      );
      await expect(member.query(
        "insert into public.eventos_movimentacao(evento_id,fazenda_id,from_lote_id,to_lote_id,from_pasto_id,to_pasto_id) values($1,$2,$3,$3,$4,$5)",
        [event, farm, lots[0], pastures[0], destination],
      )).rejects.toMatchObject({ message: "GENERIC_LOT_PASTURE_WRITER_DISABLED" });
    }
    const id = await animal();
    await expect(
      member.query(
        "insert into public.eventos(id,fazenda_id,dominio,occurred_at,animal_id) values($1,$2,'movimentacao',now(),$3)",
        [crypto.randomUUID(), farm, id],
      ),
    ).rejects.toMatchObject({
      code: "42501",
      message: "GENERIC_ANIMAL_MOVEMENT_WRITER_DISABLED",
    });
    const input = command(id);
    expect((await apply(input)).status).toBe("STATE_APPLIED");
    await expect(
      member.query(
        "insert into public.eventos_movimentacao(evento_id,fazenda_id,from_lote_id,to_lote_id) values($1,$2,$3,$4)",
        [input.event_id, farm, lots[0], lots[1]],
      ),
    ).rejects.toMatchObject({
      code: "42501",
      message: "GENERIC_ANIMAL_MOVEMENT_WRITER_DISABLED",
    });
    const outside = await actorClient(outsider);
    try {
      await expect(
        outside.query(
          "insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id) values($1,$2,'movimentacao',now(),$3)",
          [crypto.randomUUID(), farm, lots[0]],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await outside.end();
    }
    await expect(
      admin.query(
        "insert into public.eventos(id,fazenda_id,dominio,occurred_at,lote_id) values($1,$2,'movimentacao',now(),$3)",
        [crypto.randomUUID(), farm, otherLot],
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("P1 simple movement commits fact/detail/state/receipt and increments both tokens once", async () => {
    const id = await animal();
    const input = command(id);
    const result = await apply(input);
    expect(result).toMatchObject({
      status: "STATE_APPLIED",
      movement_version_before: "0",
      movement_version_after: "1",
      head_after: input.event_id,
    });
    expect(await current(id)).toMatchObject({
      lote_id: lots[1],
      movement_version: "1",
      movement_head_event_id: input.event_id,
      revision: "2",
    });
    await facts(input, 1);
  });

  it("P2 replay after another movement and rename returns original receipt without effect", async () => {
    const id = await animal();
    const first = command(id);
    const original = await apply(first);
    const second = command(id, {
      from_lote_id: lots[1],
      to_lote_id: lots[2],
      movement_base: after(first, original.command_digest),
    });
    expect((await apply(second)).status).toBe("STATE_APPLIED");
    await member.query("update public.animais set nome='renamed' where id=$1", [
      id,
    ]);
    const before = await current(id);
    expect(await apply(first)).toEqual({ ...original, replayed: true });
    expect(await current(id)).toEqual(before);
    await facts(first, 1);
  });

  it("P3 same factual identity with different valid payload is IDENTITY_DIVERGENCE", async () => {
    const id = await animal();
    const input = command(id);
    await apply(input);
    expect(await apply({ ...input, to_lote_id: lots[2] })).toMatchObject({
      status: "CONFLICT",
      reason_code: "IDENTITY_DIVERGENCE",
    });
    await facts(input, 1);
    expect((await current(id)).movement_version).toBe("1");
  });

  it("P4 two overlapping sessions from one snapshot preserve both facts and accept one effect", async () => {
    const id = await animal();
    const first = command(id);
    const second = command(id, { to_lote_id: lots[2] });
    const clients = await Promise.all([actorClient(), actorClient()]);
    try {
      await clients[0]!.query("begin");
      const winner = await apply(first, clients[0]);
      expect(winner.status).toBe("STATE_APPLIED");
      const pid = (await clients[1]!.query("select pg_backend_pid() as pid"))
        .rows[0].pid;
      const competing = apply(second, clients[1]);
      let observedLockWait = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const activity = (
          await admin.query(
            "select wait_event_type from pg_stat_activity where pid=$1",
            [pid],
          )
        ).rows[0];
        if (activity?.wait_event_type === "Lock") {
          observedLockWait = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await clients[0]!.query("commit");
      expect((await competing).status).toBe("PROJECTION_CONFLICT");
      expect(observedLockWait).toBe(true);
      await facts(first, 1);
      await facts(second, 1);
      expect((await current(id)).movement_version).toBe("1");
    } finally {
      await clients[0]!.query("rollback");
      await Promise.all(clients.map((client) => client.end()));
    }
  });

  it("P5 concurrent rename advances generic revision, not location validity", async () => {
    const id = await animal();
    const offline = command(id);
    const editor = await actorClient();
    try {
      await editor.query(
        "update public.animais set nome='new cadastro' where id=$1",
        [id],
      );
    } finally {
      await editor.end();
    }
    expect(await current(id)).toMatchObject({
      revision: "2",
      movement_version: "0",
    });
    expect((await apply(offline)).status).toBe("STATE_APPLIED");
    expect(await current(id)).toMatchObject({
      nome: "new cadastro",
      revision: "3",
      movement_version: "1",
    });
  });

  it.each([
    ["future first", "12:55:00", "11:05:00"],
    ["past first", "11:05:00", "12:55:00"],
    ["same time", "12:00:00", "12:00:00"],
  ])(
    "operational clock authority: %s does not override accepted CAS",
    async (_label, firstTime, secondTime) => {
      const id = await animal();
      const first = command(id, { occurred_at: `2026-10-01T${firstTime}Z` });
      const second = command(id, {
        to_lote_id: lots[2],
        occurred_at: `2026-10-01T${secondTime}Z`,
      });
      expect((await apply(first)).status).toBe("STATE_APPLIED");
      expect((await apply(second)).status).toBe("PROJECTION_CONFLICT");
      await facts(first, 1);
      await facts(second, 1);
      expect(await current(id)).toMatchObject({
        lote_id: lots[1],
        movement_version: "1",
      });
    },
  );

  it.each(["vendido", "morto", "retirado"])(
    "P6 critical status %s invalidates old movement once",
    async (status) => {
      const id = await animal();
      const offline = command(id);
      await member.query(
        "update public.animais set status=$2,lote_id=null where id=$1",
        [id, status],
      );
      expect((await current(id)).movement_version).toBe("1");
      expect((await apply(offline)).status).toBe("PROJECTION_CONFLICT");
      expect(await current(id)).toMatchObject({
        status,
        lote_id: null,
        movement_version: "1",
      });
      await facts(offline, 1);
    },
  );

  it("P7 tombstone invalidates token and blocks projection while keeping valid fact", async () => {
    const id = await animal();
    const offline = command(id);
    await member.query(
      "update public.animais set deleted_at=now() where id=$1",
      [id],
    );
    expect((await current(id)).movement_version).toBe("1");
    expect((await apply(offline)).status).toBe("PROJECTION_CONFLICT");
    expect((await current(id)).lote_id).toBe(lots[0]);
    await facts(offline, 1);
  });

  it("P8 ABA A→B→A rejects token from the first A", async () => {
    const id = await animal();
    const stale = command(id, { to_lote_id: lots[2] });
    const first = command(id);
    const r = await apply(first);
    const back = command(id, {
      from_lote_id: lots[1],
      to_lote_id: lots[0],
      movement_base: after(first, r.command_digest),
    });
    expect((await apply(back)).status).toBe("STATE_APPLIED");
    expect(await current(id)).toMatchObject({
      lote_id: lots[0],
      movement_version: "2",
    });
    expect((await apply(stale)).status).toBe("PROJECTION_CONFLICT");
    await facts(stale, 1);
  });

  it("P9 offline A→B→C→D resolves immutable parent digests without future client tokens", async () => {
    const id = await animal();
    const commands: Command[] = [];
    let previous: Command | undefined;
    for (let i = 1; i <= 3; i++) {
      let base: unknown = {
        kind: "snapshot",
        movement_version: "0",
        head_event_id: null,
      };
      if (previous) {
        const digest = (
          await member.query(
            "select public.animal_lot_movement_command_digest_v1($1::jsonb) as digest",
            [JSON.stringify(previous)],
          )
        ).rows[0].digest;
        base = after(previous, digest);
      }
      previous = command(id, {
        from_lote_id: lots[i - 1],
        to_lote_id: lots[i],
        movement_base: base,
      });
      commands.push(previous);
    }
    for (const input of commands)
      expect((await apply(input)).status).toBe("STATE_APPLIED");
    expect(await current(id)).toMatchObject({
      lote_id: lots[3],
      movement_version: "3",
      movement_head_event_id: commands[2]!.event_id,
    });
  });

  it("P10 missing parent persists dependency and original pending replay even after parent arrives", async () => {
    const id = await animal();
    const parent = command(id);
    const digest = (
      await member.query(
        "select public.animal_lot_movement_command_digest_v1($1::jsonb) as digest",
        [JSON.stringify(parent)],
      )
    ).rows[0].digest;
    const child = command(id, {
      from_lote_id: lots[1],
      to_lote_id: lots[2],
      movement_base: after(parent, digest),
    });
    const initial = await apply(child);
    expect(initial.status).toBe("PENDING_CAUSAL_DEPENDENCY");
    await facts(child, 1);
    expect(await current(id)).toMatchObject({
      lote_id: lots[0],
      movement_version: "0",
    });
    await member.end();
    member = await actorClient(); // New DB session, not in-memory dependency.
    expect(
      (
        await member.query(
          "select predecessor_event_id from public.animal_lot_movement_receipts where event_id=$1",
          [child.event_id],
        )
      ).rows[0].predecessor_event_id,
    ).toBe(parent.event_id);
    expect((await apply(parent)).status).toBe("STATE_APPLIED");
    expect(await apply(child)).toEqual({ ...initial, replayed: true });
    expect((await current(id)).lote_id).toBe(lots[2]); // Server resolves durable pending.
  });

  it("P11 cross-farm subject/destination and outsider fail before any facts", async () => {
    const id = await animal();
    const foreign = command(id, {
      fazenda_id: otherFarm,
      to_lote_id: otherLot,
    });
    expect((await apply(foreign)).status).toBe("REJECTED");
    await facts(foreign, 0);
    const crossLot = command(id, { to_lote_id: otherLot });
    expect((await apply(crossLot)).status).toBe("REJECTED");
    await facts(crossLot, 0);
    const outsiderClient = await actorClient(outsider);
    const input = command(id);
    try {
      expect((await apply(input, outsiderClient)).status).toBe("REJECTED");
    } finally {
      await outsiderClient.end();
    }
    await facts(input, 0);
  });

  it("P12 nonexistent destination, origin, animal and unsupported correction create no fact", async () => {
    const id = await animal();
    for (const overrides of [
      { to_lote_id: crypto.randomUUID() },
      { from_lote_id: crypto.randomUUID() },
      { subject_id: crypto.randomUUID() },
      { corrige_evento_id: crypto.randomUUID() },
    ]) {
      const input = command(id, overrides);
      expect((await apply(input)).status).toBe("REJECTED");
      await facts(input, 0);
    }
  });

  it("failed, wrong-digest and superseded parents never authorize a successor", async () => {
    const id = await animal();
    const first = command(id);
    const firstReceipt = await apply(first);
    const losing = command(id, { to_lote_id: lots[2] });
    const losingReceipt = await apply(losing);
    expect(losingReceipt.status).toBe("PROJECTION_CONFLICT");
    const failedChild = command(id, {
      from_lote_id: lots[2],
      to_lote_id: lots[3],
      movement_base: after(losing, losingReceipt.command_digest),
    });
    expect((await apply(failedChild)).reason_code).toBe(
      "PREDECESSOR_NOT_STATE_APPLIED",
    );
    const badDigest = command(id, {
      from_lote_id: lots[1],
      to_lote_id: lots[2],
      movement_base: after(first, "0".repeat(64)),
    });
    expect((await apply(badDigest)).status).toBe("PROJECTION_CONFLICT");
    await member.query(
      "update public.animais set status='vendido' where id=$1",
      [id],
    );
    await member.query("update public.animais set status='ativo' where id=$1", [
      id,
    ]);
    const oldChild = command(id, {
      from_lote_id: lots[1],
      to_lote_id: lots[2],
      movement_base: after(first, firstReceipt.command_digest),
    });
    expect((await apply(oldChild)).status).toBe("PROJECTION_CONFLICT");
    expect((await current(id)).movement_version).toBe("3");
  });

  it("direct SQL/API roles cannot forge metadata, spoof GUC, switch tenant or bypass movement", async () => {
    const id = await animal();
    await member.query(
      "select set_config('rebanhosync.movement_authorized','on',false)",
    );
    for (const [sql, params] of [
      ["update public.animais set lote_id=$2 where id=$1", [id, lots[1]]],
      ["update public.animais set movement_version=99 where id=$1", [id]],
      [
        "update public.animais set movement_head_event_id=$2 where id=$1",
        [id, crypto.randomUUID()],
      ],
      ["update public.animais set fazenda_id=$2 where id=$1", [id, otherFarm]],
    ] as const)
      await expect(member.query(sql, [...params])).rejects.toMatchObject({
        code: "42501",
      });
    const service = await actorClient(user, "service_role");
    try {
      await expect(
        service.query("update public.animais set lote_id=$2 where id=$1", [
          id,
          lots[1],
        ]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        service.query("delete from public.animais where id=$1", [id]),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await service.end();
    }
    expect(await current(id)).toMatchObject({
      lote_id: lots[0],
      movement_version: "0",
    });
    expect(
      (
        await admin.query(
          "select pg_has_role('authenticated','rebanhosync_movement_executor','MEMBER') as member, pg_has_role('service_role','rebanhosync_movement_executor','MEMBER') as service",
        )
      ).rows[0],
    ).toEqual({ member: false, service: false });
    await expect(
      member.query("set role rebanhosync_movement_executor"),
    ).rejects.toMatchObject({ code: "42501" });
    expect(
      (
        await admin.query(
          "select rolcanlogin,rolsuper,rolbypassrls from pg_roles where rolname='rebanhosync_movement_executor'",
        )
      ).rows[0],
    ).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false });
    expect(
      (
        await admin.query(
          "select bool_and(not has_parameter_privilege(role_name, 'session_replication_role', 'SET')) as guarded from unnest(array['authenticated','service_role']) role_name",
        )
      ).rows[0].guarded,
    ).toBe(true);
  });

  it("technical initialization does not fabricate historical head; supplied token rejected", async () => {
    const id = crypto.randomUUID();
    await expect(
      member.query(
        "insert into public.animais(id,fazenda_id,identificacao,sexo,movement_version) values ($1::uuid,$2,$1::uuid::text,'F',55)",
        [id, farm],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    const fresh = await animal();
    expect(await current(fresh)).toMatchObject({
      movement_version: "0",
      movement_head_event_id: null,
    });
  });

  it("history-only preserves distinct same-content facts without clock-based projection", async () => {
    const id = await animal();
    const first = command(id, {
      movement_mode: "history_only",
      movement_base: null,
      occurred_at: "2026-10-01T12:55:00Z",
    });
    const second = command(id, {
      movement_mode: "history_only",
      movement_base: null,
      occurred_at: "2026-10-01T11:05:00Z",
    });
    for (const input of [
      first,
      second,
      command(id, {
        ...first,
        event_id: crypto.randomUUID(),
        client_op_id: crypto.randomUUID(),
      }),
    ]) {
      expect((await apply(input)).status).toBe("HISTORY_ONLY");
      await facts(input, 1);
    }
    expect((await current(id)).movement_version).toBe("0");
  });

  it("canonical digest ignores JSON key order, numeric scale and equivalent timezone spelling", async () => {
    const input = command(await animal(), {
      payload: { z: [1, "á"], a: true },
    });
    const changedOrder = Object.fromEntries(Object.entries(input).reverse());
    changedOrder.occurred_at = "2026-10-01T09:00:00-03:00";
    const literal = JSON.stringify(changedOrder).replace(
      '[1,"á"]',
      '[1.00,"á"]',
    );
    const digests = await member.query(
      "select public.animal_lot_movement_command_digest_v1($1) as a,public.animal_lot_movement_command_digest_v1($2) as b",
      [JSON.stringify(input), literal],
    );
    expect(digests.rows[0].a).toBe(digests.rows[0].b);
  });

  it("receipt and command-managed facts remain immutable; outsider cannot read receipts", async () => {
    const input = command(await animal());
    await apply(input);
    await expect(
      member.query(
        "update public.animal_lot_movement_receipts set result='HISTORY_ONLY' where event_id=$1",
        [input.event_id],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      admin.query(
        "update public.animal_lot_movement_receipts set result='HISTORY_ONLY' where event_id=$1",
        [input.event_id],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      admin.query("update public.eventos set deleted_at=now() where id=$1", [
        input.event_id,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      admin.query(
        "delete from public.eventos_movimentacao where evento_id=$1",
        [input.event_id],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    const client = await actorClient(outsider);
    try {
      expect(
        (
          await client.query(
            "select count(*)::int as n from public.animal_lot_movement_receipts",
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      await client.end();
    }
  });

  it("failure after factual inserts rolls back base/detail/state/receipt together", async () => {
    const id = await animal();
    const input = command(id);
    // A test-only constraint fault at the LAST write proves the transactional boundary.
    await admin.query(
      "create function public.movement_test_receipt_fault() returns trigger language plpgsql as $$ begin if new.command_input->>'observacoes'='FAULT_TEST' then raise exception 'receipt fault' using errcode='23514'; end if; return new; end $$",
    );
    await admin.query(
      "create trigger movement_test_receipt_fault before insert on public.animal_lot_movement_receipts for each row execute function public.movement_test_receipt_fault()",
    );
    try {
      input.observacoes = "FAULT_TEST";
      expect((await apply(input)).status).toBe("REJECTED");
      await facts(input, 0);
      expect(await current(id)).toMatchObject({
        lote_id: lots[0],
        movement_version: "0",
        revision: "1",
      });
    } finally {
      await admin.query(
        "drop trigger movement_test_receipt_fault on public.animal_lot_movement_receipts",
      );
      await admin.query("drop function public.movement_test_receipt_fault()");
    }
  });
});
