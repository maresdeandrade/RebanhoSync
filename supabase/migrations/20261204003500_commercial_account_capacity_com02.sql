-- COM-02: capacidade contratada e indicadores comerciais derivados.
-- A capacidade pertence à conta; consumo continua derivado dos fatos e vínculos ativos.

alter table public.commercial_accounts
  add column contracted_animal_capacity integer,
  add column capacity_version bigint not null default 0,
  add constraint ck_commercial_accounts_capacity_nonnegative
    check (contracted_animal_capacity is null or contracted_animal_capacity >= 0),
  add constraint ck_commercial_accounts_capacity_version_nonnegative
    check (capacity_version >= 0);

comment on column public.commercial_accounts.contracted_animal_capacity is
  'Capacidade animal contratada da conta comercial; NULL significa não configurada, não zero nem ilimitada.';
comment on column public.commercial_accounts.capacity_version is
  'Versão CAS incrementada somente por alterações efetivas da capacidade comercial.';

-- Uma única definição canônica do consumo faturável, compartilhada pelas RPCs.
create function public.internal_commercial_account_active_animal_count(
  p_commercial_account_id uuid
)
returns bigint
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select count(distinct a.id)::bigint
  from public.commercial_account_farm_links as l
  join public.fazendas as f on f.id = l.fazenda_id
  join public.animais as a on a.fazenda_id = f.id
  where l.commercial_account_id = p_commercial_account_id
    and l.status = 'active'
    and f.deleted_at is null
    and a.status = 'ativo'
    and a.deleted_at is null;
$$;

revoke all on function public.internal_commercial_account_active_animal_count(uuid)
  from public, anon, authenticated, service_role;

-- Mantém assinatura, autorização e lock da RPC integrada na PR #322;
-- somente centraliza a regra de contagem para impedir divergência futura.
create or replace function public.get_commercial_account_active_animal_count(
  p_commercial_account_id uuid
)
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

  select ca.financial_responsible_user_id into v_responsible
  from public.commercial_accounts as ca
  where ca.id = p_commercial_account_id
  for share;
  if not found or v_responsible <> v_actor then
    raise exception 'COMMERCIAL_ACCOUNT_FORBIDDEN' using errcode = '42501';
  end if;

  v_count := public.internal_commercial_account_active_animal_count(p_commercial_account_id);
  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.get_commercial_account_active_animal_count(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_commercial_account_active_animal_count(uuid)
  to authenticated;

-- Os dados de capacidade e consumo são lidos por uma única instrução SQL,
-- sob o snapshot estável da função; o responsável não recebe fichas de animais.
create function public.get_commercial_account_capacity_snapshot(
  p_commercial_account_id uuid
)
returns table (
  contracted_animal_capacity integer,
  active_animal_count bigint,
  available_animal_capacity bigint,
  excess_animal_count bigint,
  capacity_status text,
  capacity_version bigint
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_capacity integer;
  v_usage bigint;
  v_version bigint;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select ca.contracted_animal_capacity,
         public.internal_commercial_account_active_animal_count(ca.id),
         ca.capacity_version
    into v_capacity, v_usage, v_version
  from public.commercial_accounts as ca
  where ca.id = p_commercial_account_id
    and ca.financial_responsible_user_id = v_actor;

  if not found then
    raise exception 'COMMERCIAL_ACCOUNT_FORBIDDEN' using errcode = '42501';
  end if;

  return query
  select v_capacity,
         v_usage,
         case when v_capacity is null then null::bigint
              else greatest(v_capacity::bigint - v_usage, 0::bigint) end,
         case when v_capacity is null then null::bigint
              else greatest(v_usage - v_capacity::bigint, 0::bigint) end,
         case when v_capacity is null then 'NOT_CONFIGURED'
              when v_usage < v_capacity::bigint then 'WITHIN_LIMIT'
              when v_usage = v_capacity::bigint then 'AT_LIMIT'
              else 'OVER_LIMIT' end,
         v_version;
end;
$$;

revoke all on function public.get_commercial_account_capacity_snapshot(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_commercial_account_capacity_snapshot(uuid)
  to authenticated;

-- Identidade da operação reutiliza a PK do log administrativo já append-only.
-- NOOP é auditado com ação própria para permitir replay determinístico sem
-- registrá-lo ou apresentá-lo como alteração efetiva de capacidade.
create function public.admin_set_commercial_account_capacity(
  p_commercial_account_id uuid,
  p_contracted_animal_capacity integer,
  p_expected_version bigint,
  p_operation_id uuid,
  p_reference text default null
)
returns table (
  previous_capacity integer,
  contracted_animal_capacity integer,
  capacity_version bigint,
  changed boolean,
  replayed boolean
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor uuid := auth.uid();
  v_account public.commercial_accounts%rowtype;
  v_existing public.app_admin_audit_events%rowtype;
  v_previous integer;
  v_new_version bigint;
  v_reference text := nullif(btrim(p_reference), '');
  v_action text;
  v_changed boolean;
begin
  if v_actor is null then
    raise exception 'COMMERCIAL_AUTH_REQUIRED' using errcode = '42501';
  end if;
  if not public.is_app_admin() then
    raise exception 'COMMERCIAL_ADMIN_REQUIRED' using errcode = '42501';
  end if;
  if p_commercial_account_id is null
     or p_expected_version is null or p_expected_version < 0
     or p_operation_id is null then
    raise exception 'COMMERCIAL_CAPACITY_INVALID' using errcode = '22023';
  end if;
  if p_contracted_animal_capacity is null or p_contracted_animal_capacity < 0 then
    raise exception 'COMMERCIAL_CAPACITY_INVALID' using errcode = '22023';
  end if;
  if char_length(v_reference) > 500 then
    raise exception 'COMMERCIAL_CAPACITY_REFERENCE_INVALID' using errcode = '22023';
  end if;

  -- Serializa o mesmo UUID mesmo se um cliente tentar reutilizá-lo em outra conta.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_id::text, 0)
  );

  select ae.* into v_existing
  from public.app_admin_audit_events as ae
  where ae.id = p_operation_id;
  if found then
    if v_existing.actor_user_id is distinct from v_actor
       or v_existing.action not in (
         'COMMERCIAL_ACCOUNT_CAPACITY_SET',
         'COMMERCIAL_ACCOUNT_CAPACITY_NOOP'
       )
       or v_existing.target_type is distinct from 'commercial_account'
       or v_existing.target_id is distinct from p_commercial_account_id::text
       or v_existing.metadata ->> 'expected_version' is distinct from p_expected_version::text
       or v_existing.metadata ->> 'requested_capacity' is distinct from p_contracted_animal_capacity::text
       or v_existing.metadata ->> 'reference' is distinct from v_reference then
      raise exception 'COMMERCIAL_CAPACITY_OPERATION_ID_REUSED' using errcode = '22023';
    end if;

    return query
    select (v_existing.state_before ->> 'contracted_animal_capacity')::integer,
           (v_existing.state_after ->> 'contracted_animal_capacity')::integer,
           (v_existing.state_after ->> 'capacity_version')::bigint,
           v_existing.action = 'COMMERCIAL_ACCOUNT_CAPACITY_SET',
           true;
    return;
  end if;

  select ca.* into v_account
  from public.commercial_accounts as ca
  where ca.id = p_commercial_account_id
  for update;
  if not found then
    raise exception 'COMMERCIAL_ACCOUNT_NOT_FOUND' using errcode = '22023';
  end if;
  if v_account.financial_responsible_user_id = v_actor then
    raise exception 'COMMERCIAL_CAPACITY_SELF_ADMIN_FORBIDDEN' using errcode = '42501';
  end if;
  if v_account.capacity_version <> p_expected_version then
    raise exception 'COMMERCIAL_CAPACITY_VERSION_CONFLICT' using errcode = '40001';
  end if;

  v_previous := v_account.contracted_animal_capacity;
  v_changed := v_previous is distinct from p_contracted_animal_capacity;
  v_new_version := v_account.capacity_version;
  if v_changed then
    if v_new_version = 9223372036854775807 then
      raise exception 'COMMERCIAL_CAPACITY_VERSION_EXHAUSTED' using errcode = '22003';
    end if;
    v_new_version := v_new_version + 1;
    update public.commercial_accounts as ca
    set contracted_animal_capacity = p_contracted_animal_capacity,
        capacity_version = v_new_version,
        updated_at = clock_timestamp()
    where ca.id = p_commercial_account_id;
    v_action := 'COMMERCIAL_ACCOUNT_CAPACITY_SET';
  else
    v_action := 'COMMERCIAL_ACCOUNT_CAPACITY_NOOP';
  end if;

  insert into public.app_admin_audit_events (
    id,
    actor_user_id,
    action,
    target_type,
    target_id,
    state_before,
    state_after,
    metadata
  ) values (
    p_operation_id,
    v_actor,
    v_action,
    'commercial_account',
    p_commercial_account_id::text,
    jsonb_build_object(
      'contracted_animal_capacity', v_previous,
      'capacity_version', v_account.capacity_version
    ),
    jsonb_build_object(
      'contracted_animal_capacity', p_contracted_animal_capacity,
      'capacity_version', v_new_version
    ),
    jsonb_build_object(
      'operation_id', p_operation_id,
      'expected_version', p_expected_version,
      'requested_capacity', p_contracted_animal_capacity,
      'reference', v_reference
    )
  );

  return query
  select v_previous,
         p_contracted_animal_capacity,
         v_new_version,
         v_changed,
         false;
end;
$$;

revoke all on function public.admin_set_commercial_account_capacity(uuid, integer, bigint, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_commercial_account_capacity(uuid, integer, bigint, uuid, text)
  to authenticated;
