-- Forward-only: withdrawal consequences are committed with the existing batch.
create table public.animal_withdrawal_agenda_receipts (
  fazenda_id uuid not null references public.fazendas(id),
  client_op_id uuid not null,
  animal_id uuid not null,
  link_id uuid not null,
  agenda_id uuid not null,
  kind text not null check (kind in ('common', 'sanitary')),
  root_id uuid,
  primary key (fazenda_id, client_op_id, agenda_id, kind)
);
alter table public.animal_withdrawal_agenda_receipts enable row level security;
revoke all on public.animal_withdrawal_agenda_receipts from public, anon, authenticated, service_role;

-- The sanitary write guard requires service_role as current_user. This bridge is
-- only callable by the owner of the withdrawal transaction, never by clients.
create function public.internal_withdrawal_sanitary_v1(actor uuid, farm uuid, animal uuid, link uuid, operation uuid)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare item record;
begin
  perform set_config('rebanhosync.sanitario_v3_farm',farm::text,true);
  perform set_config('rebanhosync.sanitario_v3_actor',actor::text,true);
  for item in
    select a.id, a.obrigacao_origem_agenda_id from public.sanitario_agenda_v2 a
    join public.sanitario_agenda_animais_v2 p on p.agenda_id=a.id and p.fazenda_id=a.fazenda_id
    where a.fazenda_id=farm and a.deleted_at is null and a.status='programada'
      and p.animal_id=animal and p.planned_status='planejado' and p.execution_evento_id is null
    order by a.id for update of a, p
  loop
    if item.obrigacao_origem_agenda_id is null then
      raise exception 'WITHDRAWAL_SANITARY_ROOT_CONFLICT' using errcode='40001';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('sanitario:claim:'||farm::text||':'||item.obrigacao_origem_agenda_id::text||':'||animal::text,0));
    if exists(select 1 from public.sanitario_atendimentos x where x.fazenda_id=farm
      and x.obrigacao_origem_agenda_id=item.obrigacao_origem_agenda_id and x.animal_id=animal) then
      raise exception 'WITHDRAWAL_SANITARY_ATTENDANCE_CONFLICT' using errcode='40001';
    end if;
    update public.sanitario_agenda_animais_v2 p set planned_status='nao_executado',not_executed_reason='retirada:'||link::text
      where p.fazenda_id=farm and p.agenda_id=item.id and p.animal_id=animal;
    update public.sanitario_agenda_v2 a set operational_revision=a.operational_revision+1,closing_barrier=null
      where a.fazenda_id=farm and a.id=item.id;
    insert into public.animal_withdrawal_agenda_receipts values(farm,operation,animal,link,item.id,'sanitary',item.obrigacao_origem_agenda_id);
  end loop;
  perform set_config('rebanhosync.sanitario_v3_farm','',true);
  perform set_config('rebanhosync.sanitario_v3_actor','',true);
end $$;
grant create on schema public to service_role;
alter function public.internal_withdrawal_sanitary_v1(uuid,uuid,uuid,uuid,uuid) owner to service_role;
revoke create on schema public from service_role;
revoke all on function public.internal_withdrawal_sanitary_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.internal_withdrawal_sanitary_v1(uuid,uuid,uuid,uuid,uuid) to postgres;
grant select, insert on public.animal_withdrawal_agenda_receipts to service_role;

alter function public.internal_animal_withdrawal_batch_v1(uuid,jsonb) rename to internal_animal_withdrawal_batch_before_agendas_v1;
revoke all on function public.internal_animal_withdrawal_batch_before_agendas_v1(uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.internal_animal_withdrawal_v1(uuid,jsonb) from public,anon,authenticated,service_role;

create function public.internal_animal_withdrawal_batch_v1(actor_user_id uuid, commands jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb; entry jsonb; item record; farm uuid; animal uuid; link uuid; operation uuid;
begin
  result := public.internal_animal_withdrawal_batch_before_agendas_v1(actor_user_id,commands);
  for entry in select value from jsonb_array_elements(commands) order by value->>'animal_id' loop
    -- Already acknowledged batches, including pre-cutover receipts, are never reapplied.
    if exists(select 1 from jsonb_array_elements(result) r where r->>'animal_id'=entry->>'animal_id' and (r->>'replayed')::boolean) then continue; end if;
    farm := (entry->>'fazenda_id')::uuid; animal := (entry->>'animal_id')::uuid;
    link := (entry->>'link_id')::uuid; operation := (entry->>'client_op_id')::uuid;
    for item in update public.agenda_itens a set status='cancelado'
      where a.fazenda_id=farm and a.animal_id=animal and a.deleted_at is null
        and a.status='agendado' and a.dominio<>'sanitario' returning a.id
    loop
      insert into public.animal_withdrawal_agenda_receipts values(farm,operation,animal,link,item.id,'common',null);
    end loop;
    perform public.internal_withdrawal_sanitary_v1(actor_user_id,farm,animal,link,operation);
  end loop;
  return result;
end $$;
revoke all on function public.internal_animal_withdrawal_batch_v1(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.internal_animal_withdrawal_batch_v1(uuid,jsonb) to service_role;

create function public.guard_withdrawal_agenda_cancellation() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if old.status='cancelado' and (new.status is distinct from old.status or new.id is distinct from old.id
    or new.fazenda_id is distinct from old.fazenda_id or new.animal_id is distinct from old.animal_id)
    and exists(select 1 from public.animal_withdrawal_agenda_receipts r where r.fazenda_id=old.fazenda_id
      and r.agenda_id=old.id and r.animal_id=old.animal_id and r.kind='common') then
    raise exception 'WITHDRAWAL_AGENDA_CANCELLATION_IMMUTABLE' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.guard_withdrawal_agenda_cancellation() from public,anon,authenticated,service_role;
create trigger withdrawal_agenda_cancellation_guard before update on public.agenda_itens
  for each row execute function public.guard_withdrawal_agenda_cancellation();

-- Preserve the prohibition even if a later target replacement removes the row.
do $$
declare definition text; anchor text := 'select array_agg(s.animal_id order by s.animal_id) into v_collisions';
begin
  definition := pg_get_functiondef('public.internal_sanitario_sync_v2_apply_factual_core(uuid,uuid,integer,uuid,uuid,bigint,public.sanitario_sync_v2_event_input,public.sanitario_sync_v2_detail_input,public.sanitario_sync_v2_event_animal_input[])'::regprocedure);
  if (length(definition)-length(replace(definition,anchor,'')))/length(anchor) <> 1 then
    raise exception 'WITHDRAWAL_SANITARY_BASELINE_MISMATCH';
  end if;
  definition := replace(definition,anchor,$guard$
    if exists(select 1 from public.animal_withdrawal_agenda_receipts r
      where r.fazenda_id=fazenda_id and r.kind='sanitary' and r.root_id=v_agenda.obrigacao_origem_agenda_id
        and r.animal_id=any(v_animal_ids)) then
      raise exception 'SANITARIO_PARTICIPANT_WITHDRAWN' using errcode='PT409';
    end if;
    select array_agg(s.animal_id order by s.animal_id) into v_collisions$guard$);
  execute definition;
end $$;
