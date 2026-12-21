-- J14: atomic factual death, state and ordinary agenda cancellations.
create table public.animal_death_receipts (
  fazenda_id uuid not null references public.fazendas(id),
  client_op_id uuid not null,
  actor_user_id uuid not null references auth.users(id),
  command jsonb not null,
  result jsonb not null,
  primary key (fazenda_id, client_op_id)
);
alter table public.animal_death_receipts enable row level security;
revoke all on public.animal_death_receipts from public, anon, authenticated;
grant select, insert on public.animal_death_receipts to service_role;

-- The existing sanitary admission is SECURITY INVOKER and checks current_user.
-- This bridge is callable only by the death function owner.
create function public.internal_animal_death_sanitary_v1(actor_user_id uuid, farm uuid, operation jsonb)
returns jsonb language sql security definer set search_path = pg_catalog, public as $$
  select public.internal_sanitario_admit_v3(actor_user_id, farm, 'death_participant', operation, false);
$$;
grant create on schema public to service_role;
alter function public.internal_animal_death_sanitary_v1(uuid,uuid,jsonb) owner to service_role;
revoke create on schema public from service_role;
revoke all on function public.internal_animal_death_sanitary_v1(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.internal_animal_death_sanitary_v1(uuid,uuid,jsonb) to postgres;

create function public.internal_animal_death_v1(actor_user_id uuid, command jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
#variable_conflict use_variable
declare
  farm uuid := (command->>'fazenda_id')::uuid;
  operation_id uuid := (command->>'client_op_id')::uuid;
  tx_id uuid := (command->>'client_tx_id')::uuid;
  client text := command->>'client_id';
  animal_id uuid := (command->>'animal_id')::uuid;
  event_id uuid := (command#>>'{event,id}')::uuid;
  expected_revision bigint := (command->>'expected_revision')::bigint;
  exit_date date := (command->>'data_saida')::date;
  occurred timestamptz := (command#>>'{event,occurred_at}')::timestamptz;
  animal public.animais%rowtype;
  prior public.animal_death_receipts%rowtype;
  agenda_op jsonb;
  agenda_result jsonb;
  agenda_results jsonb := '[]'::jsonb;
  sanitary_op jsonb;
  sanitary_result jsonb;
  sanitary_results jsonb := '[]'::jsonb;
  answer jsonb;
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'DEATH_SERVICE_ROLE_REQUIRED' using errcode = '42501';
  end if;
  if farm is null or operation_id is null or tx_id is null or nullif(btrim(client),'') is null
     or animal_id is null or event_id is null or expected_revision is null or expected_revision < 1
     or exit_date is null or occurred is null or command#>>'{event,dominio}' is distinct from 'obito'
     or command#>>'{event,animal_id}' is distinct from animal_id::text
     or jsonb_typeof(command->'agendas') is distinct from 'array' then
    raise exception 'DEATH_INVALID_COMMAND' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.user_fazendas m join public.fazendas f on f.id=m.fazenda_id
    where m.user_id=actor_user_id and m.fazenda_id=farm and m.deleted_at is null
      and f.deleted_at is null and m.role in ('owner','manager','cowboy')
  ) then raise exception 'DEATH_FORBIDDEN' using errcode='42501'; end if;
  perform set_config('request.jwt.claim.sub', actor_user_id::text, true);
  perform pg_advisory_xact_lock(hashtextextended('death:' || farm::text || ':' || operation_id::text, 0));
  select r.* into prior from public.animal_death_receipts r
    where r.fazenda_id=farm and r.client_op_id=operation_id;
  if found then
    if prior.actor_user_id is distinct from actor_user_id or prior.command is distinct from command then
      raise exception 'DEATH_IDENTITY_CONFLICT' using errcode='23505';
    end if;
    return prior.result || jsonb_build_object('replayed',true);
  end if;
  select a.* into animal from public.animais a where a.id=animal_id and a.fazenda_id=farm for update;
  if not found or animal.deleted_at is not null or animal.status <> 'ativo'
     or animal.revision is distinct from expected_revision then
    raise exception 'DEATH_ANIMAL_CONFLICT' using errcode='40001';
  end if;
  if command ? 'sanitary' and jsonb_typeof(command->'sanitary') is distinct from 'array' then
    raise exception 'DEATH_SANITARY_INVALID' using errcode='22023';
  end if;
  if exists (
    select 1 from public.agenda_itens a
    where a.fazenda_id=farm and a.animal_id=animal_id and a.deleted_at is null
      and a.status='agendado' and a.dominio<>'sanitario'
      and not exists (select 1 from jsonb_array_elements(command->'agendas') item where item->>'agenda_id'=a.id::text)
  ) or exists (
    select 1 from public.sanitario_agenda_animais_v2 p
    join public.sanitario_agenda_v2 a on a.id=p.agenda_id and a.fazenda_id=p.fazenda_id
    where p.fazenda_id=farm and p.animal_id=animal_id and p.planned_status='planejado'
      and p.execution_evento_id is null and a.deleted_at is null and a.status='programada'
      and not exists (select 1 from jsonb_array_elements(coalesce(command->'sanitary','[]'::jsonb)) item
        where item#>>'{payload,agenda_id}'=a.id::text)
  ) then raise exception 'DEATH_AGENDA_SET_CONFLICT' using errcode='40001'; end if;
  insert into public.eventos(id,fazenda_id,dominio,occurred_at,animal_id,lote_id,source_task_id,
    source_tx_id,source_client_op_id,corrige_evento_id,sanitario_caso_id,observacoes,payload,
    client_id,client_op_id,client_tx_id,client_recorded_at)
  values(event_id,farm,'obito',occurred,animal_id,(command#>>'{event,lote_id}')::uuid,
    (command#>>'{event,source_task_id}')::uuid,(command#>>'{event,source_tx_id}')::uuid,
    (command#>>'{event,source_client_op_id}')::uuid,(command#>>'{event,corrige_evento_id}')::uuid,
    (command#>>'{event,sanitario_caso_id}')::uuid,command#>>'{event,observacoes}',
    coalesce(command#>'{event,payload}','{}'::jsonb),client,operation_id,tx_id,
    coalesce((command#>>'{event,client_recorded_at}')::timestamptz,now()));
  update public.animais a set status='morto',data_saida=exit_date,lote_id=null
    where a.id=animal_id and a.fazenda_id=farm;
  for agenda_op in select value from jsonb_array_elements(command->'agendas') loop
    agenda_result := public.internal_obito_agenda_cancel(actor_user_id,farm,
      (agenda_op->>'agenda_id')::uuid,animal_id,event_id,(agenda_op->>'client_op_id')::uuid,tx_id,client);
    if agenda_result->>'outcome' is distinct from 'applied' then
      raise exception 'DEATH_AGENDA_CONFLICT' using errcode='40001';
    end if;
    agenda_results := agenda_results || jsonb_build_array(agenda_result);
  end loop;
  for sanitary_op in select value from jsonb_array_elements(coalesce(command->'sanitary','[]'::jsonb)) loop
    if sanitary_op#>>'{payload,animal_id}' is distinct from animal_id::text
       or sanitary_op#>>'{payload,death_event_id}' is distinct from event_id::text
       or (sanitary_op ? 'fazenda_id' and sanitary_op->>'fazenda_id' is distinct from farm::text)
       or sanitary_op->>'client_tx_id' is distinct from tx_id::text
       or sanitary_op->>'command' is distinct from 'death_participant'
       or sanitary_op->>'contract_version' is distinct from '3' then
      raise exception 'DEATH_SANITARY_INVALID' using errcode='22023';
    end if;
    sanitary_result := public.internal_animal_death_sanitary_v1(actor_user_id,farm,
      sanitary_op || jsonb_build_object('actor_user_id',actor_user_id,'fazenda_id',farm,'client_id',client));
    if sanitary_result->>'outcome' is distinct from 'applied' then
      raise exception 'DEATH_SANITARY_CONFLICT' using errcode='40001';
    end if;
    sanitary_results := sanitary_results || jsonb_build_array(sanitary_result);
  end loop;
  answer := jsonb_build_object('animal_id',animal_id,'event_id',event_id,'agendas',agenda_results,
    'sanitary',sanitary_results,'replayed',false);
  insert into public.animal_death_receipts(fazenda_id,client_op_id,actor_user_id,command,result)
    values(farm,operation_id,actor_user_id,command,answer);
  return answer;
end $$;
revoke all on function public.internal_animal_death_v1(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.internal_animal_death_v1(uuid,jsonb) to service_role;
