-- J14: atomic physical removal from an existing livestock partnership.
-- This entry point is restricted to the authenticated edge service.
create table public.animal_withdrawal_receipts (
  fazenda_id uuid not null references public.fazendas(id),
  client_op_id uuid not null,
  actor_user_id uuid not null references auth.users(id),
  command jsonb not null,
  result jsonb not null,
  primary key (fazenda_id, client_op_id)
);
alter table public.animal_withdrawal_receipts enable row level security;
revoke all on public.animal_withdrawal_receipts from public, anon, authenticated;
grant select, insert on public.animal_withdrawal_receipts to service_role;

create table public.animal_withdrawal_batch_receipts (
  fazenda_id uuid not null references public.fazendas(id),
  client_tx_id uuid not null,
  actor_user_id uuid not null references auth.users(id),
  commands jsonb not null,
  primary key (fazenda_id, client_tx_id)
);
alter table public.animal_withdrawal_batch_receipts enable row level security;
revoke all on public.animal_withdrawal_batch_receipts from public, anon, authenticated;

create function public.internal_animal_withdrawal_v1(actor_user_id uuid, command jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
#variable_conflict use_variable
declare
  farm uuid := (command->>'fazenda_id')::uuid;
  operation_id uuid := (command->>'client_op_id')::uuid;
  animal_id uuid := (command->>'animal_id')::uuid;
  link_id uuid := (command->>'link_id')::uuid;
  expected_revision bigint := (command->>'expected_revision')::bigint;
  exit_date date := (command->>'data_saida')::date;
  reason text := command->>'motivo_saida';
  animal public.animais%rowtype;
  link public.sociedade_animais%rowtype;
  prior public.animal_withdrawal_receipts%rowtype;
  answer jsonb;
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'WITHDRAWAL_SERVICE_ROLE_REQUIRED' using errcode = '42501';
  end if;
  if (command ? 'animal_payload' and jsonb_typeof(command->'animal_payload') <> 'object')
     or (command ? 'link_payload' and jsonb_typeof(command->'link_payload') <> 'object') then
    raise exception 'WITHDRAWAL_INVALID_PAYLOAD' using errcode = '22023';
  end if;
  if farm is null or operation_id is null or animal_id is null or link_id is null
     or expected_revision is null or expected_revision < 1 or exit_date is null
     or reason is null or reason not in ('retirada_sociedade', 'encerramento_sociedade') then
    raise exception 'WITHDRAWAL_INVALID_COMMAND' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.user_fazendas m join public.fazendas f on f.id = m.fazenda_id
    where m.user_id = actor_user_id and m.fazenda_id = farm and m.deleted_at is null
      and f.deleted_at is null and m.role in ('owner', 'manager')
  ) then
    raise exception 'WITHDRAWAL_FORBIDDEN' using errcode = '42501';
  end if;
  -- Existing animal triggers authorize their sanitary recompute through auth.uid().
  perform set_config('request.jwt.claim.sub', actor_user_id::text, true);
  perform pg_advisory_xact_lock(hashtextextended('withdrawal:' || farm::text || ':' || operation_id::text, 0));
  select r.* into prior from public.animal_withdrawal_receipts r
    where r.fazenda_id = farm and r.client_op_id = operation_id;
  if found then
    if prior.actor_user_id is distinct from actor_user_id or prior.command is distinct from command then
      raise exception 'WITHDRAWAL_IDENTITY_CONFLICT' using errcode = '23505';
    end if;
    return prior.result || jsonb_build_object('replayed', true);
  end if;
  select a.* into animal from public.animais a where a.id = animal_id and a.fazenda_id = farm for update;
  if not found or animal.deleted_at is not null or animal.status <> 'ativo'
     or animal.revision is distinct from expected_revision then
    raise exception 'WITHDRAWAL_ANIMAL_CONFLICT' using errcode = '40001';
  end if;
  select s.* into link from public.sociedade_animais s
    where s.id = link_id and s.fazenda_id = farm and s.animal_id = animal_id for update;
  if not found or link.deleted_at is not null or link.status <> 'ativo' then
    raise exception 'WITHDRAWAL_LINK_CONFLICT' using errcode = '40001';
  end if;
  update public.sociedade_animais s set status = 'encerrado', data_saida = exit_date, motivo_saida = reason,
    payload = coalesce(command->'link_payload', s.payload)
    where s.id = link_id and s.fazenda_id = farm;
  update public.animais a set status = 'retirado', data_saida = exit_date, lote_id = null,
    payload = coalesce(command->'animal_payload', a.payload)
    where a.id = animal_id and a.fazenda_id = farm;
  answer := jsonb_build_object('animal_id', animal_id, 'link_id', link_id, 'replayed', false);
  insert into public.animal_withdrawal_receipts(fazenda_id, client_op_id, actor_user_id, command, result)
    values(farm, operation_id, actor_user_id, command, answer);
  return answer;
end $$;
revoke all on function public.internal_animal_withdrawal_v1(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.internal_animal_withdrawal_v1(uuid, jsonb) to service_role;


-- Multiple animals selected in one gesture commit or roll back together.
create function public.internal_animal_withdrawal_batch_v1(actor_user_id uuid, commands jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
#variable_conflict use_variable
declare
  entry jsonb;
  farm uuid;
  transaction_id uuid;
  total integer;
  previous integer;
  output jsonb := '[]'::jsonb;
  society_id uuid;
  society public.sociedades_pecuarias%rowtype;
  batch_prior public.animal_withdrawal_batch_receipts%rowtype;
  extra jsonb;
  extra_link public.sociedade_animais%rowtype;
  extra_animal public.animais%rowtype;
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'WITHDRAWAL_SERVICE_ROLE_REQUIRED' using errcode='42501';
  end if;
  if jsonb_typeof(commands) is distinct from 'array' then
    raise exception 'WITHDRAWAL_BATCH_INVALID' using errcode='22023';
  end if;
  total := jsonb_array_length(commands);
  if total < 1 or total > 500 then raise exception 'WITHDRAWAL_BATCH_INVALID' using errcode='22023'; end if;
  farm := (commands->0->>'fazenda_id')::uuid;
  transaction_id := (commands->0->>'client_tx_id')::uuid;
  if farm is null or transaction_id is null or exists(
    select 1 from jsonb_array_elements(commands) e
    where e->>'fazenda_id' is distinct from farm::text or e->>'client_tx_id' is distinct from transaction_id::text
  ) or (select count(distinct e->>'client_op_id') from jsonb_array_elements(commands) e) <> total
    or (select count(distinct e->>'animal_id') from jsonb_array_elements(commands) e) <> total
    or (select count(distinct e->>'link_id') from jsonb_array_elements(commands) e) <> total then
    raise exception 'WITHDRAWAL_BATCH_INVALID' using errcode='22023';
  end if;
  if not exists (
    select 1 from public.user_fazendas m join public.fazendas f on f.id=m.fazenda_id
    where m.user_id=actor_user_id and m.fazenda_id=farm and m.deleted_at is null
      and f.deleted_at is null and m.role in ('owner','manager')
  ) then raise exception 'WITHDRAWAL_FORBIDDEN' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('withdrawal-batch:'||farm::text||':'||transaction_id::text,0));
  select r.* into batch_prior from public.animal_withdrawal_batch_receipts r
    where r.fazenda_id=farm and r.client_tx_id=transaction_id;
  if found and (batch_prior.actor_user_id is distinct from actor_user_id or batch_prior.commands is distinct from commands) then
    raise exception 'WITHDRAWAL_BATCH_IDENTITY_CONFLICT' using errcode='23505';
  end if;
  select count(*) into previous from public.animal_withdrawal_receipts r
    where r.fazenda_id=farm and r.client_op_id in
      (select (e->>'client_op_id')::uuid from jsonb_array_elements(commands) e);
  if previous <> 0 and previous <> total then
    raise exception 'WITHDRAWAL_PARTIAL_RECEIPTS' using errcode='23505';
  end if;
  if (previous = total) is distinct from (batch_prior.client_tx_id is not null) then
    raise exception 'WITHDRAWAL_BATCH_RECEIPT_CONFLICT' using errcode='23505';
  end if;
  if commands->0 ? 'society_close' then
    society_id := (commands->0#>>'{society_close,id}')::uuid;
    if society_id is null or exists (
      select 1 from jsonb_array_elements(commands) e
      where e->'society_close' is distinct from commands->0->'society_close'
        or e->>'motivo_saida' is distinct from 'encerramento_sociedade'
        or e->>'data_saida' is distinct from commands->0#>>'{society_close,data_fim}'
        or e->'additional_links' is distinct from commands->0->'additional_links'
    ) then raise exception 'WITHDRAWAL_SOCIETY_INVALID' using errcode='22023'; end if;
    if jsonb_typeof(commands->0->'additional_links') is distinct from 'array' then
      raise exception 'WITHDRAWAL_SOCIETY_INVALID' using errcode='22023';
    end if;
    select s.* into society from public.sociedades_pecuarias s
      where s.id=society_id and s.fazenda_id=farm for update;
    if not found or society.deleted_at is not null then
      raise exception 'WITHDRAWAL_SOCIETY_CONFLICT' using errcode='40001';
    end if;
    if previous=0 then
      if society.status <> 'ativa' or exists(
        select 1 from public.sociedade_animais l
        where l.fazenda_id=farm and l.sociedade_id=society_id and l.status='ativo' and l.deleted_at is null
          and not exists(select 1 from jsonb_array_elements(commands) e where e->>'link_id'=l.id::text)
          and not exists(select 1 from jsonb_array_elements(commands->0->'additional_links') e where e->>'id'=l.id::text)
      ) or exists(
        select 1 from jsonb_array_elements(commands) e
        where not exists(select 1 from public.sociedade_animais l where l.id=(e->>'link_id')::uuid
          and l.fazenda_id=farm and l.sociedade_id=society_id and l.status='ativo' and l.deleted_at is null)
      ) then raise exception 'WITHDRAWAL_SOCIETY_CONFLICT' using errcode='40001'; end if;
      for extra in select value from jsonb_array_elements(commands->0->'additional_links') order by value->>'id' loop
        if extra->>'id' is null or extra->>'client_op_id' is null
          or extra->>'motivo_saida' is distinct from 'encerramento_sociedade'
          or extra->>'data_saida' is distinct from commands->0#>>'{society_close,data_fim}'
          or (extra ? 'payload' and jsonb_typeof(extra->'payload') <> 'object')
          or exists(select 1 from jsonb_array_elements(commands) e where e->>'link_id'=extra->>'id') then
          raise exception 'WITHDRAWAL_SOCIETY_INVALID' using errcode='22023';
        end if;
        select l.* into extra_link from public.sociedade_animais l
          where l.id=(extra->>'id')::uuid and l.fazenda_id=farm and l.sociedade_id=society_id for update;
        if not found or extra_link.deleted_at is not null or extra_link.status <> 'ativo' then
          raise exception 'WITHDRAWAL_SOCIETY_CONFLICT' using errcode='40001';
        end if;
        select a.* into extra_animal from public.animais a
          where a.id=extra_link.animal_id and a.fazenda_id=farm for update;
        if not found or extra_animal.deleted_at is not null or extra_animal.status = 'ativo' then
          raise exception 'WITHDRAWAL_SOCIETY_CONFLICT' using errcode='40001';
        end if;
        update public.sociedade_animais l set status='encerrado', data_saida=(extra->>'data_saida')::date,
          motivo_saida=extra->>'motivo_saida', payload=coalesce(extra->'payload',l.payload)
          where l.id=extra_link.id and l.fazenda_id=farm;
      end loop;
      update public.sociedades_pecuarias s set status='encerrada',
        data_fim=(commands->0#>>'{society_close,data_fim}')::date
        where s.id=society_id and s.fazenda_id=farm;
    elsif society.status <> 'encerrada' or society.data_fim is distinct from (commands->0#>>'{society_close,data_fim}')::date then
      raise exception 'WITHDRAWAL_SOCIETY_CONFLICT' using errcode='40001';
    end if;
  end if;
  -- Stable ordering prevents two overlapping batches from taking animal locks in opposite order.
  for entry in select e from jsonb_array_elements(commands) e order by e->>'animal_id' loop
    output := output || jsonb_build_array(public.internal_animal_withdrawal_v1(actor_user_id,entry));
  end loop;
  if previous=0 then
    insert into public.animal_withdrawal_batch_receipts(fazenda_id,client_tx_id,actor_user_id,commands)
      values(farm,transaction_id,actor_user_id,commands);
  end if;
  return output;
end $$;
revoke all on function public.internal_animal_withdrawal_batch_v1(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.internal_animal_withdrawal_batch_v1(uuid,jsonb) to service_role;
