-- Fundação de contas comerciais. Não altera membership operacional nem sync.
-- A contagem é derivada diretamente de animais/status/deleted_at; não é persistida.

create table public.commercial_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  financial_responsible_user_id uuid not null references auth.users(id) on delete restrict,
  pending_financial_responsible_user_id uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint ck_commercial_account_responsible_transfer
    check (pending_financial_responsible_user_id is null
      or pending_financial_responsible_user_id <> financial_responsible_user_id)
);

comment on table public.commercial_accounts is
  'Conta comercial separada de Auth e membership operacional; quantidade faturável é derivada, nunca armazenada.';
comment on column public.commercial_accounts.financial_responsible_user_id is
  'Identidade Auth responsável financeiramente; não é inferida de fazendas.created_by ou user_fazendas.';

create table public.commercial_account_farm_links (
  id uuid primary key default gen_random_uuid(),
  commercial_account_id uuid not null references public.commercial_accounts(id) on delete restrict,
  fazenda_id uuid not null references public.fazendas(id) on delete restrict,
  status text not null default 'pending'
    check (status in ('pending', 'active', 'declined', 'cancelled', 'ended')),
  requested_by uuid references auth.users(id) on delete set null,
  requested_at timestamptz not null default clock_timestamp(),
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  ended_by uuid references auth.users(id) on delete set null,
  ended_at timestamptz,
  constraint ck_commercial_account_farm_link_lifecycle check (
    (status = 'pending' and approved_at is null and ended_at is null)
    or (status = 'active' and approved_at is not null and ended_at is null)
    or (status in ('declined', 'cancelled') and approved_at is null and ended_at is not null)
    or (status = 'ended' and approved_at is not null and ended_at is not null)
  )
);

comment on table public.commercial_account_farm_links is
  'Histórico de solicitações comerciais; status active exige aprovação de proprietário operacional ativo.';

-- Uma fazenda só pode contar para uma conta ativa; reativações criam novo vínculo histórico.
create unique index uq_commercial_account_farm_links_active_farm
  on public.commercial_account_farm_links (fazenda_id)
  where status = 'active';

create unique index uq_commercial_account_farm_links_pending_pair
  on public.commercial_account_farm_links (commercial_account_id, fazenda_id)
  where status = 'pending';

create index ix_commercial_account_farm_links_active_account
  on public.commercial_account_farm_links (commercial_account_id, fazenda_id)
  where status = 'active';

alter table public.commercial_accounts enable row level security;
alter table public.commercial_account_farm_links enable row level security;

create policy commercial_accounts_select_responsible
  on public.commercial_accounts for select to authenticated
  using (financial_responsible_user_id = auth.uid());

create policy commercial_account_farm_links_select_parties
  on public.commercial_account_farm_links for select to authenticated
  using (
    exists (
      select 1
      from public.commercial_accounts ca
      where ca.id = commercial_account_id
        and ca.financial_responsible_user_id = auth.uid()
    )
    or public.role_in_fazenda(fazenda_id, array['owner']::public.farm_role_enum[])
  );

revoke all privileges on table public.commercial_accounts,
  public.commercial_account_farm_links from public, anon, authenticated, service_role;
grant select on table public.commercial_accounts,
  public.commercial_account_farm_links to authenticated;

create function public.create_commercial_account(p_name text)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_name text := nullif(btrim(p_name), '');
  v_id uuid;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;
  if v_name is null or char_length(v_name) > 120 then
    raise exception 'COMMERCIAL_ACCOUNT_NAME_INVALID' using errcode = '22023';
  end if;

  insert into public.commercial_accounts (name, financial_responsible_user_id, created_by)
  values (v_name, v_actor, v_actor)
  returning id into v_id;

  return v_id;
end;
$$;

create function public.request_commercial_farm_link(
  p_commercial_account_id uuid,
  p_fazenda_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_account public.commercial_accounts%rowtype;
  v_link public.commercial_account_farm_links%rowtype;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select * into v_account
  from public.commercial_accounts
  where id = p_commercial_account_id
  for update;
  if not found or v_account.financial_responsible_user_id <> v_actor then
    raise exception 'COMMERCIAL_ACCOUNT_FORBIDDEN' using errcode = '42501';
  end if;

  perform 1 from public.fazendas
  where id = p_fazenda_id and deleted_at is null
  for update;
  if not found then
    raise exception 'COMMERCIAL_FARM_NOT_AVAILABLE' using errcode = '22023';
  end if;

  select * into v_link
  from public.commercial_account_farm_links
  where fazenda_id = p_fazenda_id and status = 'active';
  if found then
    if v_link.commercial_account_id = p_commercial_account_id then
      return v_link.id;
    end if;
    raise exception 'COMMERCIAL_FARM_ALREADY_LINKED' using errcode = '23505';
  end if;

  select * into v_link
  from public.commercial_account_farm_links
  where commercial_account_id = p_commercial_account_id
    and fazenda_id = p_fazenda_id and status = 'pending'
  for update;
  if found then
    return v_link.id;
  end if;

  insert into public.commercial_account_farm_links (
    commercial_account_id, fazenda_id, requested_by
  ) values (
    p_commercial_account_id, p_fazenda_id, v_actor
  ) returning * into v_link;

  return v_link.id;
end;
$$;

create function public.approve_commercial_farm_link(p_link_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_account_id uuid;
  v_farm_id uuid;
  v_link public.commercial_account_farm_links%rowtype;
  v_account public.commercial_accounts%rowtype;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select commercial_account_id, fazenda_id
    into v_account_id, v_farm_id
  from public.commercial_account_farm_links
  where id = p_link_id;
  if not found then
    raise exception 'COMMERCIAL_LINK_NOT_FOUND' using errcode = '22023';
  end if;

  select * into v_account
  from public.commercial_accounts
  where id = v_account_id
  for update;
  if not found then
    raise exception 'COMMERCIAL_LINK_NOT_FOUND' using errcode = '22023';
  end if;

  perform 1 from public.fazendas
  where id = v_farm_id and deleted_at is null
  for update;
  if not found then
    raise exception 'COMMERCIAL_FARM_NOT_AVAILABLE' using errcode = '22023';
  end if;

  select * into v_link
  from public.commercial_account_farm_links
  where id = p_link_id
  for update;
  if not found then
    raise exception 'COMMERCIAL_LINK_NOT_FOUND' using errcode = '22023';
  end if;

  if not public.role_in_fazenda(v_farm_id, array['owner']::public.farm_role_enum[]) then
    raise exception 'COMMERCIAL_FARM_OWNER_REQUIRED' using errcode = '42501';
  end if;
  if v_link.status = 'active' then
    return;
  end if;
  if v_link.status <> 'pending' then
    raise exception 'COMMERCIAL_LINK_NOT_PENDING' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.commercial_account_farm_links active_link
    where active_link.fazenda_id = v_farm_id and active_link.status = 'active'
  ) then
    raise exception 'COMMERCIAL_FARM_ALREADY_LINKED' using errcode = '23505';
  end if;

  update public.commercial_account_farm_links
  set status = 'active', approved_by = v_actor, approved_at = clock_timestamp()
  where id = p_link_id;
end;
$$;

create function public.end_commercial_farm_link(p_link_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_account_id uuid;
  v_farm_id uuid;
  v_link public.commercial_account_farm_links%rowtype;
  v_account public.commercial_accounts%rowtype;
  v_is_responsible boolean;
  v_is_farm_owner boolean;
  v_next_status text;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select commercial_account_id, fazenda_id
    into v_account_id, v_farm_id
  from public.commercial_account_farm_links
  where id = p_link_id;
  if not found then
    raise exception 'COMMERCIAL_LINK_NOT_FOUND' using errcode = '22023';
  end if;

  select * into v_account
  from public.commercial_accounts
  where id = v_account_id
  for update;
  if not found then
    raise exception 'COMMERCIAL_LINK_NOT_FOUND' using errcode = '22023';
  end if;

  perform 1 from public.fazendas where id = v_farm_id for update;
  if not found then
    raise exception 'COMMERCIAL_FARM_NOT_AVAILABLE' using errcode = '22023';
  end if;

  select * into v_link
  from public.commercial_account_farm_links
  where id = p_link_id
  for update;
  if not found then
    raise exception 'COMMERCIAL_LINK_NOT_FOUND' using errcode = '22023';
  end if;

  v_is_responsible := v_account.financial_responsible_user_id = v_actor;
  v_is_farm_owner := public.role_in_fazenda(v_farm_id, array['owner']::public.farm_role_enum[]);
  if not v_is_responsible and not v_is_farm_owner then
    raise exception 'COMMERCIAL_LINK_FORBIDDEN' using errcode = '42501';
  end if;

  if v_link.status in ('declined', 'cancelled', 'ended') then
    return;
  end if;
  if v_link.status = 'pending' then
    if v_is_responsible then
      v_next_status := 'cancelled';
    else
      v_next_status := 'declined';
    end if;
  else
    v_next_status := 'ended';
  end if;

  update public.commercial_account_farm_links
  set status = v_next_status, ended_by = v_actor, ended_at = clock_timestamp()
  where id = p_link_id;
end;
$$;

create function public.start_commercial_responsible_transfer(
  p_commercial_account_id uuid,
  p_new_responsible_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_account public.commercial_accounts%rowtype;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;
  if p_new_responsible_user_id is null then
    raise exception 'COMMERCIAL_TRANSFER_TARGET_INVALID' using errcode = '22023';
  end if;

  select * into v_account
  from public.commercial_accounts
  where id = p_commercial_account_id
  for update;
  if not found or v_account.financial_responsible_user_id <> v_actor then
    raise exception 'COMMERCIAL_ACCOUNT_FORBIDDEN' using errcode = '42501';
  end if;
  if p_new_responsible_user_id = v_actor
    or not exists (select 1 from auth.users u where u.id = p_new_responsible_user_id) then
    raise exception 'COMMERCIAL_TRANSFER_TARGET_INVALID' using errcode = '22023';
  end if;
  if v_account.pending_financial_responsible_user_id = p_new_responsible_user_id then
    return;
  end if;
  if v_account.pending_financial_responsible_user_id is not null then
    raise exception 'COMMERCIAL_TRANSFER_ALREADY_PENDING' using errcode = '23505';
  end if;

  update public.commercial_accounts
  set pending_financial_responsible_user_id = p_new_responsible_user_id,
      updated_at = clock_timestamp()
  where id = p_commercial_account_id;
end;
$$;

create function public.accept_commercial_responsible_transfer(p_commercial_account_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_account public.commercial_accounts%rowtype;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select * into v_account
  from public.commercial_accounts
  where id = p_commercial_account_id
  for update;
  if not found then
    raise exception 'COMMERCIAL_ACCOUNT_NOT_FOUND' using errcode = '22023';
  end if;
  if v_account.pending_financial_responsible_user_id = v_actor then
    update public.commercial_accounts
    set financial_responsible_user_id = v_actor,
        pending_financial_responsible_user_id = null,
        updated_at = clock_timestamp()
    where id = p_commercial_account_id;
    return;
  end if;
  if v_account.financial_responsible_user_id = v_actor
    and v_account.pending_financial_responsible_user_id is null then
    return;
  end if;
  raise exception 'COMMERCIAL_TRANSFER_ACCEPTANCE_REQUIRED' using errcode = '42501';
end;
$$;

create function public.cancel_commercial_responsible_transfer(p_commercial_account_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_account public.commercial_accounts%rowtype;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select * into v_account
  from public.commercial_accounts
  where id = p_commercial_account_id
  for update;
  if not found then
    raise exception 'COMMERCIAL_ACCOUNT_NOT_FOUND' using errcode = '22023';
  end if;
  if v_account.pending_financial_responsible_user_id is null then
    if v_account.financial_responsible_user_id = v_actor then
      return;
    end if;
    raise exception 'COMMERCIAL_TRANSFER_FORBIDDEN' using errcode = '42501';
  end if;
  if v_account.financial_responsible_user_id <> v_actor
    and v_account.pending_financial_responsible_user_id <> v_actor then
    raise exception 'COMMERCIAL_TRANSFER_FORBIDDEN' using errcode = '42501';
  end if;

  update public.commercial_accounts
  set pending_financial_responsible_user_id = null,
      updated_at = clock_timestamp()
  where id = p_commercial_account_id;
end;
$$;

create function public.get_commercial_account_active_animal_count(p_commercial_account_id uuid)
returns bigint
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_responsible uuid;
  v_count bigint;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select financial_responsible_user_id into v_responsible
  from public.commercial_accounts
  where id = p_commercial_account_id
  for share;
  if not found or v_responsible <> v_actor then
    raise exception 'COMMERCIAL_ACCOUNT_FORBIDDEN' using errcode = '42501';
  end if;

  select count(distinct a.id)::bigint into v_count
  from public.commercial_account_farm_links l
  join public.fazendas f on f.id = l.fazenda_id
  join public.animais a on a.fazenda_id = f.id
  where l.commercial_account_id = p_commercial_account_id
    and l.status = 'active'
    and f.deleted_at is null
    and a.status = 'ativo'
    and a.deleted_at is null;

  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.create_commercial_account(text) from public, anon, authenticated;
revoke all on function public.request_commercial_farm_link(uuid, uuid) from public, anon, authenticated;
revoke all on function public.approve_commercial_farm_link(uuid) from public, anon, authenticated;
revoke all on function public.end_commercial_farm_link(uuid) from public, anon, authenticated;
revoke all on function public.start_commercial_responsible_transfer(uuid, uuid) from public, anon, authenticated;
revoke all on function public.accept_commercial_responsible_transfer(uuid) from public, anon, authenticated;
revoke all on function public.cancel_commercial_responsible_transfer(uuid) from public, anon, authenticated;
revoke all on function public.get_commercial_account_active_animal_count(uuid) from public, anon, authenticated;

grant execute on function public.create_commercial_account(text) to authenticated;
grant execute on function public.request_commercial_farm_link(uuid, uuid) to authenticated;
grant execute on function public.approve_commercial_farm_link(uuid) to authenticated;
grant execute on function public.end_commercial_farm_link(uuid) to authenticated;
grant execute on function public.start_commercial_responsible_transfer(uuid, uuid) to authenticated;
grant execute on function public.accept_commercial_responsible_transfer(uuid) to authenticated;
grant execute on function public.cancel_commercial_responsible_transfer(uuid) to authenticated;
grant execute on function public.get_commercial_account_active_animal_count(uuid) to authenticated;
