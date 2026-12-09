-- J11: server-side reproductive command. Rollout requires a coordinated client cutover.
create table public.reproduction_command_receipts (
  fazenda_id uuid not null references public.fazendas(id),
  event_id uuid not null,
  client_op_id uuid not null,
  client_tx_id uuid not null,
  command jsonb not null,
  receipt jsonb not null,
  primary key (fazenda_id, event_id),
  unique (fazenda_id, client_op_id)
);
alter table public.reproduction_command_receipts enable row level security;
create policy reproduction_receipt_read on public.reproduction_command_receipts for select
  to authenticated, rebanhosync_movement_executor using (public.has_membership(fazenda_id));
create policy reproduction_receipt_insert on public.reproduction_command_receipts for insert
  to rebanhosync_movement_executor with check (public.has_membership(fazenda_id));
revoke all on public.reproduction_command_receipts from public, anon, authenticated, service_role;
grant select, insert on public.reproduction_command_receipts to rebanhosync_movement_executor;
grant select on public.reproduction_command_receipts to authenticated;
grant select, insert on public.eventos_reproducao to rebanhosync_movement_executor;
grant create on schema public to rebanhosync_movement_executor;

create function public.guard_reproduction_command_v1() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if current_user in ('authenticated','anon','service_role') then
    if tg_table_name = 'eventos_reproducao' then
      raise exception using errcode='42501', message='REPRODUCTION_COMMAND_REQUIRED';
    elsif (tg_op = 'INSERT' and new.dominio = 'reproducao')
       or (tg_op = 'UPDATE' and (old.dominio = 'reproducao' or new.dominio = 'reproducao')) then
      raise exception using errcode='42501', message='REPRODUCTION_COMMAND_REQUIRED';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.guard_reproduction_command_v1() from public, anon, authenticated, service_role;
create trigger reproduction_event_guard before insert or update on public.eventos
  for each row execute function public.guard_reproduction_command_v1();
create trigger reproduction_detail_guard before insert or update on public.eventos_reproducao
  for each row execute function public.guard_reproduction_command_v1();

create function public.apply_reproduction_command_v1(p_command jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_variable
declare
  farm uuid := (p_command->>'fazenda_id')::uuid;
  event_id uuid := (p_command#>>'{event,id}')::uuid;
  animal_id uuid := (p_command#>>'{event,animal_id}')::uuid;
  male_id uuid := (p_command#>>'{detail,macho_id}')::uuid;
  op_id uuid := (p_command->>'client_op_id')::uuid;
  tx_id uuid := (p_command->>'client_tx_id')::uuid;
  occurred timestamptz := (p_command#>>'{event,occurred_at}')::timestamptz;
  kind text := p_command#>>'{detail,tipo}';
  episode_id uuid := (p_command#>>'{detail,payload,episode_evento_id}')::uuid;
  diagnosis_result text := p_command#>>'{detail,payload,resultado}';
  corrected_id uuid := (p_command#>>'{event,corrige_evento_id}')::uuid;
  previous public.reproduction_command_receipts%rowtype;
  result jsonb;
  fact record;
  current_episode uuid;
  pregnant boolean := false;
  base_already_present boolean := false;
begin
  if public.animal_lot_movement_actor_uid_v1() is null or public.has_membership(farm) is not true then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_FORBIDDEN');
  end if;
  if p_command->>'contract_version' is distinct from '1' or event_id is null or animal_id is null or op_id is null or tx_id is null or occurred is null
     or kind is null or kind not in ('IA','cobertura','diagnostico','parto','aborto')
     or (kind in ('IA','cobertura') and male_id is null)
     or (kind = 'diagnostico' and (episode_id is null or diagnosis_result not in ('positivo','negativo') or diagnosis_result is null))
     or (p_command#>>'{event,dominio}' is not null and p_command#>>'{event,dominio}' <> 'reproducao')
     or p_command#>>'{event,deleted_at}' is not null or p_command#>>'{detail,deleted_at}' is not null
     or jsonb_typeof(coalesce(p_command#>'{event,payload}','{}'::jsonb)) <> 'object'
     or jsonb_typeof(coalesce(p_command#>'{detail,payload}','{}'::jsonb)) <> 'object'
     or (p_command#>>'{event,fazenda_id}' is not null and p_command#>>'{event,fazenda_id}' <> farm::text)
     or (p_command#>>'{detail,fazenda_id}' is not null and p_command#>>'{detail,fazenda_id}' <> farm::text)
     or (p_command#>>'{event,client_op_id}' is not null and p_command#>>'{event,client_op_id}' <> op_id::text)
     or (p_command#>>'{event,client_tx_id}' is not null and p_command#>>'{event,client_tx_id}' <> tx_id::text)
     or (corrected_id is not null and (kind not in ('diagnostico','parto','aborto')
       or p_command#>>'{event,payload,reproduction_correction,nature}' is distinct from 'correction'
       or p_command#>>'{event,payload,reproduction_correction,corrected_event_id}' is distinct from corrected_id::text))
     or (p_command#>>'{detail,client_tx_id}' is not null and p_command#>>'{detail,client_tx_id}' <> tx_id::text)
     or (p_command#>>'{detail,evento_id}' is not null and p_command#>>'{detail,evento_id}' <> event_id::text) then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_INPUT_INVALID');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':reproduction-op:' || op_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':reproduction-event:' || event_id::text, 0));
  select * into previous from public.reproduction_command_receipts r where r.fazenda_id=farm and r.event_id=event_id;
  if found then
    if previous.command is distinct from p_command then return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE'); end if;
    return previous.receipt || jsonb_build_object('replayed',true);
  end if;
  if exists(select 1 from public.reproduction_command_receipts r where r.fazenda_id=farm and r.client_op_id=op_id) then
    return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE');
  end if;
  select exists(select 1 from public.eventos e where e.id=event_id) into base_already_present;
  if base_already_present and (
    p_command#>>'{event,client_id}' is null or p_command#>>'{event,client_recorded_at}' is null
    or not exists(select 1 from public.eventos e where e.id=event_id and e.fazenda_id=farm and e.dominio='reproducao' and e.animal_id=animal_id and e.deleted_at is null
      and e.occurred_at=occurred and e.lote_id is not distinct from (p_command#>>'{event,lote_id}')::uuid
      and e.source_task_id is not distinct from (p_command#>>'{event,source_task_id}')::uuid
      and e.source_tx_id is not distinct from (p_command#>>'{event,source_tx_id}')::uuid
      and e.source_client_op_id is not distinct from (p_command#>>'{event,source_client_op_id}')::uuid
      and e.corrige_evento_id is not distinct from corrected_id
      and e.observacoes is not distinct from p_command#>>'{event,observacoes}'
      and e.payload = coalesce(p_command#>'{event,payload}','{}'::jsonb)
      and e.client_id=p_command#>>'{event,client_id}' and e.client_op_id=op_id and e.client_tx_id=tx_id
      and e.client_recorded_at=(p_command#>>'{event,client_recorded_at}')::timestamptz)
    or exists(select 1 from public.eventos_reproducao d where d.evento_id=event_id)
  ) then return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE'); end if;
  if kind = 'diagnostico' and p_command#>>'{detail,payload,data_prevista_parto}' is not null then
    if p_command#>>'{detail,payload,data_prevista_parto}' !~ '^\d{4}-\d{2}-\d{2}$' then
      return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_DPP_INVALID');
    end if;
    begin
      perform (p_command#>>'{detail,payload,data_prevista_parto}')::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_DPP_INVALID');
    end;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':reproduction-animal:' || animal_id::text, 0));
  if corrected_id is not null and (
     not exists(select 1 from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id
       where e.id=corrected_id and e.fazenda_id=farm and e.animal_id=animal_id and e.dominio='reproducao' and e.deleted_at is null and d.deleted_at is null and d.tipo::text=kind)
     or exists(select 1 from public.eventos child where child.fazenda_id=farm and child.animal_id=animal_id and child.dominio='reproducao' and child.deleted_at is null and child.id<>event_id and child.corrige_evento_id=corrected_id)) then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_CORRECTION_INVALID');
  end if;
  if not exists(select 1 from public.animais a where a.id=animal_id and a.fazenda_id=farm and a.sexo='F' and a.deleted_at is null and a.status='ativo'
      and (a.data_nascimento is null or a.data_nascimento <= (occurred at time zone 'America/Sao_Paulo')::date))
     or (kind in ('IA','cobertura') and not exists(select 1 from public.animais a where a.id=male_id and a.fazenda_id=farm and a.sexo='M' and a.deleted_at is null and a.status='ativo' and a.habilitado_monta)) then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_ANIMAL_INVALID');
  end if;
  -- The referenced service must be an active fact of this animal and cannot
  -- occur after the diagnosis, including when only the civil day is known.
  if kind in ('diagnostico','parto','aborto') and episode_id is not null and not exists (
    select 1 from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id
    where e.id=episode_id and e.fazenda_id=farm and e.animal_id=animal_id and e.dominio='reproducao'
      and e.deleted_at is null and d.deleted_at is null and d.tipo in ('IA','cobertura')
      and ((e.occurred_at at time zone 'America/Sao_Paulo')::date < (occurred at time zone 'America/Sao_Paulo')::date
        or ((e.occurred_at at time zone 'America/Sao_Paulo')::date = (occurred at time zone 'America/Sao_Paulo')::date
          and (e.payload->>'occurrence_precision' = 'day' or p_command#>>'{event,payload,occurrence_precision}' = 'day' or e.occurred_at <= occurred)))
  ) then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_EPISODE_INVALID');
  end if;
  -- A correction chain is append-only and linear. Only its final fact is
  -- projected; malformed or unreachable chains cannot be reinterpreted.
  if exists (
       select 1 from public.eventos e
       left join public.eventos parent on parent.id=e.corrige_evento_id and parent.fazenda_id=e.fazenda_id and parent.animal_id=e.animal_id and parent.dominio='reproducao' and parent.deleted_at is null
       left join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id and d.deleted_at is null
       left join public.eventos_reproducao pd on pd.evento_id=parent.id and pd.fazenda_id=parent.fazenda_id and pd.deleted_at is null
       where e.fazenda_id=farm and e.animal_id=animal_id and e.dominio='reproducao' and e.deleted_at is null and e.id<>event_id and e.corrige_evento_id is not null
         and (parent.id is null or d.tipo is null or pd.tipo is null or d.tipo <> pd.tipo or d.tipo::text not in ('diagnostico','parto','aborto')
           or e.payload#>>'{reproduction_correction,nature}' is distinct from 'correction'
           or e.payload#>>'{reproduction_correction,corrected_event_id}' is distinct from e.corrige_evento_id::text)
     )
     or exists (select 1 from public.eventos e where e.fazenda_id=farm and e.animal_id=animal_id and e.dominio='reproducao' and e.deleted_at is null and e.id<>event_id and e.corrige_evento_id is not null group by e.corrige_evento_id having count(*) > 1)
     or exists (
       with recursive active as (select e.id,e.corrige_evento_id from public.eventos e where e.fazenda_id=farm and e.animal_id=animal_id and e.dominio='reproducao' and e.deleted_at is null and e.id<>event_id),
       reachable(id) as (select id from active where corrige_evento_id is null union select a.id from active a join reachable r on a.corrige_evento_id=r.id)
       select 1 from active a where not exists(select 1 from reachable r where r.id=a.id)
     )
     or exists (
       with timeline as (
         select e.id, e.occurred_at, e.payload as event_payload, d.payload as detail_payload
         from public.eventos e left join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id and d.deleted_at is null
         where e.fazenda_id=farm and e.animal_id=animal_id and e.dominio='reproducao' and e.deleted_at is null
           and e.id<>event_id
           and e.id is distinct from corrected_id
           and not exists(select 1 from public.eventos child where child.fazenda_id=farm and child.animal_id=animal_id and child.dominio='reproducao' and child.deleted_at is null and child.id<>event_id and child.corrige_evento_id=e.id)
         union all
         select event_id, occurred, p_command#>'{event,payload}', p_command#>'{detail,payload}'
       )
       select 1 from timeline a join timeline b on a.id < b.id
       where (a.occurred_at at time zone 'America/Sao_Paulo')::date = (b.occurred_at at time zone 'America/Sao_Paulo')::date
         and (a.event_payload->>'occurrence_precision' = 'day' or b.event_payload->>'occurrence_precision' = 'day' or a.occurred_at = b.occurred_at)
         and a.detail_payload->>'episode_evento_id' is distinct from b.id::text
         and b.detail_payload->>'episode_evento_id' is distinct from a.id::text
     ) then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_HISTORY_REQUIRES_VALIDATION');
  end if;
  for fact in
    select * from (
      select timeline.*, bool_or(event_payload->>'occurrence_precision' = 'day') over (partition by (occurred_at at time zone 'America/Sao_Paulo')::date) as day_unknown
      from (
      select e.id, e.occurred_at, d.tipo::text as tipo, d.payload, e.payload as event_payload
      from public.eventos e left join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id and d.deleted_at is null
      where e.fazenda_id=farm and e.animal_id=animal_id and e.dominio='reproducao' and e.deleted_at is null
        and e.id<>event_id
        and e.id is distinct from corrected_id
        and not exists(select 1 from public.eventos child where child.fazenda_id=farm and child.animal_id=animal_id and child.dominio='reproducao' and child.deleted_at is null and child.id<>event_id and child.corrige_evento_id=e.id)
      union all
      select event_id, occurred, kind, coalesce(p_command#>'{detail,payload}','{}'::jsonb), p_command#>'{event,payload}'
      ) timeline
    ) grouped
    order by (occurred_at at time zone 'America/Sao_Paulo')::date,
      case when day_unknown then case when tipo in ('IA','cobertura') then 0 else 1 end end,
      occurred_at, case when tipo in ('IA','cobertura') then 0 else 1 end, id
  loop
    if fact.tipo in ('IA','cobertura') then
      if pregnant then return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_SERVICE_DURING_PREGNANCY'); end if;
      current_episode := fact.id;
    elsif fact.tipo = 'diagnostico' then
      if current_episode is null or fact.payload->>'resultado' not in ('positivo','negativo') or fact.payload->>'resultado' is null
         or fact.payload->>'episode_evento_id' is distinct from current_episode::text then
        return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_HISTORY_REQUIRES_VALIDATION');
      end if;
      pregnant := fact.payload->>'resultado' = 'positivo';
      if not pregnant then current_episode := null; end if;
    elsif fact.tipo in ('parto','aborto') then
      if fact.payload->>'episode_evento_id' is distinct from current_episode::text then
        return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_HISTORY_REQUIRES_VALIDATION');
      end if;
      pregnant := false;
      current_episode := null;
    else
      return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_HISTORY_REQUIRES_VALIDATION');
    end if;
  end loop;
  if (p_command#>>'{event,payload,occurrence_precision}' is not null and p_command#>>'{event,payload,occurrence_precision}' <> 'day')
     or (p_command#>>'{event,payload,occurrence_precision}' = 'day' and
       (p_command#>>'{event,payload,occurrence_date}' is distinct from to_char(occurred at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')
        or (occurred at time zone 'America/Sao_Paulo')::date > (now() at time zone 'America/Sao_Paulo')::date))
     or (p_command#>>'{event,payload,occurrence_precision}' is null and occurred > now()) then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_TIME_INVALID');
  end if;
  if not base_already_present then
    insert into public.eventos(id,fazenda_id,dominio,animal_id,lote_id,source_task_id,source_tx_id,source_client_op_id,corrige_evento_id,occurred_at,observacoes,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
      values(event_id,farm,'reproducao',animal_id,(p_command#>>'{event,lote_id}')::uuid,(p_command#>>'{event,source_task_id}')::uuid,(p_command#>>'{event,source_tx_id}')::uuid,(p_command#>>'{event,source_client_op_id}')::uuid,corrected_id,occurred,p_command#>>'{event,observacoes}',coalesce(p_command#>'{event,payload}','{}'::jsonb),coalesce(p_command#>>'{event,client_id}','server'),op_id,tx_id,coalesce((p_command#>>'{event,client_recorded_at}')::timestamptz,now()));
  end if;
  insert into public.eventos_reproducao(evento_id,fazenda_id,tipo,macho_id,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
    values(event_id,farm,kind::public.repro_tipo_enum,male_id,coalesce(p_command#>'{detail,payload}','{}'::jsonb),coalesce(p_command#>>'{detail,client_id}','server'),coalesce((p_command#>>'{detail,client_op_id}')::uuid,op_id),tx_id,coalesce((p_command#>>'{detail,client_recorded_at}')::timestamptz,now()));
  result := jsonb_build_object('status','APPLIED','fazenda_id',farm,'event_id',event_id,'client_op_id',op_id,'client_tx_id',tx_id,'replayed',false);
  insert into public.reproduction_command_receipts(fazenda_id,event_id,client_op_id,client_tx_id,command,receipt)
    values(farm,event_id,op_id,tx_id,p_command,result);
  return result;
end $$;
alter function public.apply_reproduction_command_v1(jsonb) owner to rebanhosync_movement_executor;
revoke create on schema public from rebanhosync_movement_executor;
revoke all on function public.apply_reproduction_command_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_reproduction_command_v1(jsonb) to authenticated;

-- A single authenticated statement observes receipt and facts together.
create function public.reproduction_reconciliation_snapshot_v1(p_farm uuid, p_event uuid, p_animal uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  select jsonb_build_object(
    'fazenda_id', p_farm,
    'animal', (select to_jsonb(a) from public.animais a where a.fazenda_id=p_farm and a.id=p_animal),
    'evento', (select to_jsonb(e) from public.eventos e where e.fazenda_id=p_farm and e.id=p_event),
    'detalhe', (select to_jsonb(d) from public.eventos_reproducao d where d.fazenda_id=p_farm and d.evento_id=p_event),
    'recibo', (select to_jsonb(r) from public.reproduction_command_receipts r where r.fazenda_id=p_farm and r.event_id=p_event)
  ) where auth.uid() is not null and public.has_membership(p_farm);
$$;
revoke all on function public.reproduction_reconciliation_snapshot_v1(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.reproduction_reconciliation_snapshot_v1(uuid,uuid,uuid) to authenticated;
