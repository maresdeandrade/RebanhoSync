/** @vitest-environment jsdom */
import "@testing-library/jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Membros from "../Membros";

const { from, rpc, toast, authState } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), toast: vi.fn(), authState: { activeFarmId: "farm-a", role: "owner" } }));
vi.mock("@/lib/supabase", () => ({ supabase: { from, rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => authState }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
type TestMember = { user_id: string; fazenda_id: string; role: string; accepted_at: string; deleted_at: string | null; created_at: string };
type InviteQuery = { eq: (column: string, value: unknown) => InviteQuery; is: (column: string, value: unknown) => InviteQuery; order: () => Promise<{ data: Record<string, unknown>[]; error: null }> };
const owner: TestMember = { user_id: "owner-a", fazenda_id: "farm-a", role: "owner", accepted_at: "2026-11-20T00:00:00Z", deleted_at: null, created_at: "2026-11-20T00:00:00Z" };
const member = (user_id: string, role: string, fazenda_id = "farm-a"): TestMember => ({ user_id, fazenda_id, role, accepted_at: "2026-11-20T00:00:00Z", deleted_at: null, created_at: "2026-11-20T00:00:00Z" });
let members: TestMember[] = [owner];
let profiles: Array<{ user_id: string; display_name: string; phone: string | null }> = [];
let invites: Record<string, unknown>[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  authState.activeFarmId = "farm-a";
  authState.role = "owner";
  members = [owner];
  profiles = [];
  invites = [];
  from.mockImplementation((table: string) => ({ select: (fields: string) => {
    if (table === "fazendas") return { eq: (_column: string, farmId: string) => ({ maybeSingle: async () => ({ data: farmId === "farm-a" ? { nome: "Horizonte", codigo: "HZ-01" } : { nome: "Outra fazenda", codigo: "OF-02" }, error: null }) }) };
    if (table === "user_fazendas") return { eq: async (_column: string, farmId: string) => fields.includes("!")
      ? { data: null, error: { message: "relationship not found" } }
      : { data: members.filter((row) => row.fazenda_id === farmId), error: null } };
    if (table === "user_profiles") return { in: async (_column: string, ids: string[]) => ({ data: profiles.filter((profile) => ids.includes(profile.user_id)), error: null }) };
    const filters: Array<[string, unknown]> = [];
    const chain: InviteQuery = {
      eq: (column, value) => { filters.push([column, value]); return chain; },
      is: (column, value) => { filters.push([column, value]); return chain; },
      order: async () => ({ data: invites.filter((invite) => filters.every(([column, value]) => invite[column] === value)), error: null }),
    };
    return chain;
  } }));
  rpc.mockImplementation(async (name: string, args: Record<string, unknown> = {}) => {
    if (name === "get_user_emails") return { data: members.filter((row) => (args.user_ids as string[]).includes(row.user_id)).map((row) => ({ user_id: row.user_id, email: row.user_id === "owner-a" ? "owner@example.test" : `${row.user_id}@example.test` })), error: null };
    if (name === "admin_set_member_role") { const target = members.find((row) => row.user_id === args._target_user_id); if (target) target.role = args._new_role as string; return { data: null, error: null }; }
    if (name === "admin_remove_member") { const target = members.find((row) => row.user_id === args._target_user_id); if (target) target.deleted_at = "2026-11-28T00:00:00Z"; return { data: null, error: null }; }
    if (name === "cancel_invite") { const target = invites.find((row) => row.id === args._invite_id); if (target) target.status = "cancelled"; return { data: null, error: null }; }
    return { data: null, error: null };
  });
});

it("atualiza lista e contador de convites após criar sem recarregar a página", async () => {
  rpc.mockImplementation(async (name: string) => {
    if (name === "create_invite") {
      invites = [pendingInvite("invite-a", "worker@example.test", "cowboy")];
      invites[0].token = "11111111-1111-4111-8111-111111111111";
      return { data: invites[0], error: null };
    }
    return { data: [{ user_id: "owner-a", email: "owner@example.test" }], error: null };
  });
  render(<Membros />);
  await screen.findByText("owner@example.test");
  fireEvent.click(screen.getByRole("button", { name: "Convidar membro" }));
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "worker@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Gerar convite" }));
  await screen.findByLabelText("Link do convite");
  fireEvent.click(screen.getAllByRole("button", { name: "Fechar" })[0]);
  expect(await screen.findByText("worker@example.test")).toBeInTheDocument();
  expect(screen.getByText("1 convite(s)")).toBeInTheDocument();
});
afterEach(cleanup);

it("mostra o proprietário sem perfil complementar, sem exigir uma FK inexistente", async () => {
  render(<Membros />);
  expect(await screen.findByText("owner@example.test")).toBeInTheDocument();
  expect(await screen.findByText("Horizonte · Código HZ-01")).toBeInTheDocument();
  expect(screen.getByText("Ingresso: 20/11/2026")).toBeInTheDocument();
  expect(screen.getByText("Proprietário")).toBeInTheDocument();
  expect(screen.getByText("1 pessoa(s)")).toBeInTheDocument();
  expect(screen.queryByText("Nenhum membro neste recorte")).not.toBeInTheDocument();
});

it("distingue erro na consulta de uma equipe vazia", async () => {
  const normal = from.getMockImplementation()!;
  from.mockImplementation((table: string) => table === "user_fazendas"
    ? { select: () => ({ eq: async () => ({ data: null, error: { message: "network unavailable" } }) }) }
    : normal(table));
  render(<Membros />);
  expect(await screen.findByRole("button", { name: /Tentar novamente/ })).toBeInTheDocument();
  expect(screen.queryByText("Nenhum membro neste recorte")).not.toBeInTheDocument();
});

const pendingInvite = (id: string, email: string, role: string): Record<string, unknown> => ({
  id, email, phone: null, role, token: `token-${id}`, expires_at: "2099-01-01T00:00:00Z",
  created_at: "2026-11-20T00:00:00Z", fazenda_id: "farm-a", status: "pending", deleted_at: null,
});
const openMenu = (button: HTMLElement) => fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });

it("manager vê e cancela apenas convite de vaqueiro, sem remover vínculo ativo nem alterar papéis", async () => {
  authState.role = "manager";
  members = [owner, member("manager-a", "manager"), member("cowboy-a", "cowboy")];
  profiles = [
    { user_id: "owner-a", display_name: "Proprietária", phone: "5511999991111" },
    { user_id: "manager-a", display_name: "Gerente", phone: "5511999992222" },
    { user_id: "cowboy-a", display_name: "Vaqueiro", phone: "5511999993333" },
  ];
  invites = [pendingInvite("owner-invite", "owner-invite@example.test", "owner"), pendingInvite("manager-invite", "manager-invite@example.test", "manager"), pendingInvite("cowboy-invite", "cowboy-invite@example.test", "cowboy")];
  render(<Membros />);

  expect(await screen.findByText("owner@example.test")).toBeInTheDocument();
  expect(screen.getByText("5511999992222")).toBeInTheDocument();
  expect(screen.getByText("cowboy-invite@example.test")).toBeInTheDocument();
  expect(screen.queryByText("owner-invite@example.test")).not.toBeInTheDocument();
  expect(screen.queryByText("manager-invite@example.test")).not.toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Acoes do convite" })).toHaveLength(1);

  const memberActions = screen.getAllByRole("button", { name: "Acoes do membro" });
  openMenu(memberActions[0]);
  expect(screen.queryByRole("menuitem", { name: "Ajustar papel" })).not.toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  openMenu(memberActions[1]);
  expect(screen.queryByRole("menuitem", { name: "Ajustar papel" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Revogar acesso" })).not.toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  openMenu(memberActions[2]);
  expect(screen.queryByRole("menuitem", { name: "Ajustar papel" })).not.toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Revogar acesso" })).toBeInTheDocument();

  fireEvent.keyDown(document, { key: "Escape" });
  openMenu(screen.getAllByRole("button", { name: "Acoes do convite" })[0]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Cancelar convite" }));
  expect(rpc).toHaveBeenCalledWith("cancel_invite", { _invite_id: "cowboy-invite" });
  expect(rpc).not.toHaveBeenCalledWith("admin_remove_member", expect.anything());
  expect(screen.getByText("cowboy-a@example.test")).toBeInTheDocument();
});

it("owner pode visualizar e cancelar convites de owner, manager e cowboy", async () => {
  invites = [
    pendingInvite("owner-invite", "owner-invite@example.test", "owner"),
    pendingInvite("manager-invite", "manager-invite@example.test", "manager"),
    pendingInvite("cowboy-invite", "cowboy-invite@example.test", "cowboy"),
  ];
  render(<Membros />);
  expect(await screen.findByText("owner-invite@example.test")).toBeInTheDocument();
  expect(screen.getByText("manager-invite@example.test")).toBeInTheDocument();
  expect(screen.getByText("cowboy-invite@example.test")).toBeInTheDocument();

  for (const [index, inviteId] of ["owner-invite", "manager-invite", "cowboy-invite"].entries()) {
    openMenu(screen.getAllByRole("button", { name: "Acoes do convite" })[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Cancelar convite" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("cancel_invite", { _invite_id: inviteId }));
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Acoes do convite" })).toHaveLength(2 - index));
  }
  expect(rpc).not.toHaveBeenCalledWith("admin_remove_member", expect.anything());
});

it("owner pode revogar um integrante ativo, mas não alterar nem revogar o último owner", async () => {
  members = [owner, member("cowboy-a", "cowboy")];
  profiles = [
    { user_id: "owner-a", display_name: "Proprietária", phone: null },
    { user_id: "cowboy-a", display_name: "Vaqueiro A", phone: null },
  ];
  render(<Membros />);
  expect(await screen.findByText("Vaqueiro A")).toBeInTheDocument();
  const actions = screen.getAllByRole("button", { name: "Acoes do membro" });
  openMenu(actions[0]);
  expect(screen.queryByRole("menuitem", { name: "Ajustar papel" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Revogar acesso" })).not.toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  openMenu(actions[1]);
  expect(await screen.findByRole("menuitem", { name: "Ajustar papel" })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Revogar acesso" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar revogacao" }));
  expect(await screen.findByText("Inativo")).toBeInTheDocument();
  expect(rpc).toHaveBeenCalledWith("admin_remove_member", { _fazenda_id: "farm-a", _target_user_id: "cowboy-a" });
  expect(rpc).not.toHaveBeenCalledWith("cancel_invite", expect.anything());
});

it("owner altera papel de integrante ativo pela RPC autorizada", async () => {
  members = [owner, member("cowboy-a", "cowboy")];
  profiles = [
    { user_id: "owner-a", display_name: "Proprietária", phone: null },
    { user_id: "cowboy-a", display_name: "Vaqueiro A", phone: null },
  ];
  render(<Membros />);
  expect(await screen.findByText("Vaqueiro A")).toBeInTheDocument();
  openMenu(screen.getAllByRole("button", { name: "Acoes do membro" })[1]);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Ajustar papel" }));
  fireEvent.click(screen.getAllByRole("combobox")[screen.getAllByRole("combobox").length - 1]);
  fireEvent.click(screen.getByRole("option", { name: "Gerente" }));
  fireEvent.click(screen.getByRole("button", { name: "Salvar alteracao" }));
  expect(rpc).toHaveBeenCalledWith("admin_set_member_role", { _fazenda_id: "farm-a", _target_user_id: "cowboy-a", _new_role: "manager" });
  await waitFor(() => expect(members.find((candidate) => candidate.user_id === "cowboy-a")?.role).toBe("manager"));
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Papel atualizado" }));
});

it("mantém falha de RPC de revogação visível e não simula sucesso", async () => {
  authState.role = "manager";
  members = [owner, member("cowboy-a", "cowboy")];
  profiles = [
    { user_id: "owner-a", display_name: "Proprietária", phone: null },
    { user_id: "cowboy-a", display_name: "Vaqueiro A", phone: null },
  ];
  const normalRpc = rpc.getMockImplementation()!;
  rpc.mockImplementation(async (name: string, args: Record<string, unknown> = {}) => {
    if (name === "admin_remove_member") return { data: null, error: { message: "permission denied" } };
    return normalRpc(name, args);
  });
  render(<Membros />);
  expect(await screen.findByText("Vaqueiro A")).toBeInTheDocument();
  openMenu(screen.getAllByRole("button", { name: "Acoes do membro" })[1]);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Revogar acesso" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar revogacao" }));

  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Erro ao revogar acesso", variant: "destructive" })));
  expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Acesso revogado" }));
});

it("cowboy vê contatos e papéis da equipe, sem ações administrativas nem convites", async () => {
  authState.role = "cowboy";
  members = [owner, member("manager-a", "manager"), member("cowboy-a", "cowboy")];
  profiles = [
    { user_id: "owner-a", display_name: "Proprietária", phone: "5511999991111" },
    { user_id: "manager-a", display_name: "Gerente", phone: "5511999992222" },
    { user_id: "cowboy-a", display_name: "Vaqueiro", phone: "5511999993333" },
  ];
  invites = [pendingInvite("cowboy-invite", "pending@example.test", "cowboy")];
  render(<Membros />);
  expect(await screen.findByText("owner@example.test")).toBeInTheDocument();
  expect(screen.getByText("5511999992222")).toBeInTheDocument();
  expect(screen.getAllByText("Gerente")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: "Convidar membro" })).not.toBeInTheDocument();
  expect(screen.queryByText("Convites pendentes")).not.toBeInTheDocument();
  openMenu(screen.getAllByRole("button", { name: "Acoes do membro" })[2]);
  expect(screen.queryByRole("menuitem", { name: "Ajustar papel" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Revogar acesso" })).not.toBeInTheDocument();
});

it("descarta diálogo de alteração de papel aberto quando papel ou fazenda muda", async () => {
  members = [owner, member("cowboy-a", "cowboy")];
  profiles = [
    { user_id: "owner-a", display_name: "Proprietária", phone: null },
    { user_id: "cowboy-a", display_name: "Vaqueiro A", phone: null },
  ];
  const view = render(<Membros />);
  expect(await screen.findByText("Vaqueiro A")).toBeInTheDocument();
  openMenu(screen.getAllByRole("button", { name: "Acoes do membro" })[1]);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Ajustar papel" }));
  expect(screen.getByRole("heading", { name: /papel/i })).toBeInTheDocument();

  authState.role = "manager";
  view.rerender(<Membros />);
  expect(screen.queryByRole("heading", { name: /papel/i })).not.toBeInTheDocument();

  authState.activeFarmId = "farm-b";
  authState.role = "cowboy";
  members = [member("cowboy-b", "cowboy", "farm-b")];
  profiles = [{ user_id: "cowboy-b", display_name: "Vaqueiro B", phone: null }];
  view.rerender(<Membros />);
  expect(await screen.findByText("cowboy-b@example.test")).toBeInTheDocument();
  expect(screen.queryByText("cowboy-a@example.test")).not.toBeInTheDocument();
  expect(screen.getByText("Outra fazenda · Código OF-02")).toBeInTheDocument();
});
