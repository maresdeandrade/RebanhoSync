-- J13: atomic execution of a calf milestone. Existing facts are never backfilled.
create table public.calf_journey_command_receipts (
  fazenda_id uuid not null references public.fazendas(id),
  event_id uuid not null,
  client_op_id uuid not null,
  client_tx_id uuid not null,
  command jsonb not null,
  receipt jsonb not null,
  primary key (fazenda_id, event_id),
  unique (fazenda_id, client_op_id)
);
alter table public.calf_journey_command_receipts enable row level security;
create policy calf_journey_receipt_read on public.calf_journey_command_receipts for select
  to authenticated, rebanhosync_movement_executor using (public.has_membership(fazenda_id));
create policy calf_journey_receipt_insert on public.calf_journey_command_receipts for insert
  to rebanhosync_movement_executor with check (public.has_membership(fazenda_id));
revoke all on public.calf_journey_command_receipts from public, anon, authenticated, service_role;
grant select on public.calf_journey_command_receipts to authenticated;
grant select, insert on public.calf_journey_command_receipts to rebanhosync_movement_executor;
grant select, insert on public.eventos_pesagem, public.eventos_nutricao to rebanhosync_movement_executor;
grant update (status, source_evento_id, client_id, client_op_id, client_tx_id, client_recorded_at)
  on public.agenda_itens to rebanhosync_movement_executor;
grant update (payload) on public.animais to rebanhosync_movement_executor;
grant execute on function public.apply_animal_lot_movement_v1(jsonb) to rebanhosync_movement_executor;
grant create on schema public to rebanhosync_movement_executor;

create function public.apply_calf_journey_command_v1(p_command jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_variable
declare
  farm uuid := (p_command->>'fazenda_id')::uuid;
  event_id uuid := (p_command#>>'{event,id}')::uuid;
  animal_id uuid := (p_command#>>'{event,animal_id}')::uuid;
  agenda_id uuid := (p_command->>'agenda_id')::uuid;
  op_id uuid := (p_command->>'client_op_id')::uuid;
  tx_id uuid := (p_command->>'client_tx_id')::uuid;
  occurred timestamptz := (p_command#>>'{event,occurred_at}')::timestamptz;
  recorded timestamptz := (p_command#>>'{event,client_recorded_at}')::timestamptz;
  event_payload jsonb := p_command#>'{event,payload}';
  milestone text := p_command#>>'{event,payload,milestone_key}';
  item public.agenda_itens%rowtype;
  animal public.animais%rowtype;
  previous public.calf_journey_command_receipts%rowtype;
  movement jsonb := p_command->'movement';
  movement_result jsonb;
  result jsonb;
  destination uuid;
  last_date date;
  conflict_constraint text;
  prior record;
  current_rank integer;
  prior_rank integer;
  current_day date;
  prior_day date;
begin
  if public.animal_lot_movement_actor_uid_v1() is null or public.has_membership(farm) is not true then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_FORBIDDEN');
  end if;
  if p_command->>'contract_version' is distinct from '1' or event_id is null or animal_id is null or
     agenda_id is null or op_id is null or tx_id is null or occurred is null or recorded is null or
     p_command#>>'{event,client_id}' is null or p_command#>>'{detail,client_id}' is null or
     p_command#>>'{detail,client_op_id}' is null or p_command#>>'{detail,client_recorded_at}' is null or
     p_command#>>'{event,source_task_id}' is distinct from agenda_id::text or
     p_command#>>'{detail,evento_id}' is distinct from event_id::text or
     jsonb_typeof(event_payload) is distinct from 'object' or event_payload->>'journey' is distinct from 'cria' or
     milestone is null or milestone not in ('pesagem_d7','pesagem_d30','desmame') or
     (milestone in ('pesagem_d7','pesagem_d30') and (p_command#>>'{event,dominio}' is distinct from 'pesagem' or
       jsonb_typeof(p_command#>'{detail,peso_kg}') is distinct from 'number' or
       coalesce((p_command#>>'{detail,peso_kg}')::numeric,0) <= 0 or movement is not null)) or
     (milestone = 'desmame' and (p_command#>>'{event,dominio}' is distinct from 'nutricao' or
       event_payload->>'procedimento' is distinct from 'desmame' or p_command#>>'{detail,quantidade_kg}' is not null)) or
     (event_payload->>'occurrence_precision' is not null and (event_payload->>'occurrence_precision' <> 'day' or
       event_payload->>'occurrence_date' is distinct from ((occurred at time zone 'America/Sao_Paulo')::date)::text)) then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_INPUT_INVALID');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':calf-journey-op:' || op_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':calf-journey-event:' || event_id::text, 0));
  select * into previous from public.calf_journey_command_receipts r where r.fazenda_id=farm and r.event_id=event_id;
  if found then
    if previous.command is distinct from p_command then return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE'); end if;
    return previous.receipt || jsonb_build_object('replayed',true);
  end if;
  if exists(select 1 from public.calf_journey_command_receipts r where r.fazenda_id=farm and r.client_op_id=op_id) or
     exists(select 1 from public.eventos e where e.id=event_id) then
    return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE');
  end if;
  -- Movement obtains subject/lots before the animal or any agenda FK lock.
  if milestone = 'desmame' and jsonb_typeof(movement) = 'object' then
    perform public.lock_animal_lot_movement_work_v1(farm, animal_id,
      array[(movement->>'from_lote_id')::uuid,(movement->>'to_lote_id')::uuid]);
  end if;
  select * into item from public.agenda_itens a where a.id=agenda_id and a.fazenda_id=farm for update;
  if not found or item.deleted_at is not null or item.status <> 'agendado' or item.animal_id is distinct from animal_id or
     coalesce(item.payload->>'milestone_key',item.source_ref->>'milestone_key',item.tipo) is distinct from milestone or
     item.dominio::text is distinct from p_command#>>'{event,dominio}' then
    return jsonb_build_object('status','CONFLICT','reason_code','CALF_JOURNEY_AGENDA_STALE');
  end if;
  select * into animal from public.animais a where a.id=animal_id and a.fazenda_id=farm for update;
  if not found or animal.deleted_at is not null or animal.status <> 'ativo' or
     (animal.data_nascimento is not null and (occurred at time zone 'America/Sao_Paulo')::date < animal.data_nascimento) or
     (occurred at time zone 'America/Sao_Paulo')::date > (clock_timestamp() at time zone 'America/Sao_Paulo')::date or
     (event_payload->>'occurrence_precision' is null and occurred > clock_timestamp()) then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_ANIMAL_OR_DATE_INVALID');
  end if;
  if event_payload->>'birth_event_id' is distinct from animal.payload->>'birth_event_id' or
     event_payload->>'mother_id' is distinct from animal.mae_id::text or
     (animal.payload->>'birth_event_id' is not null and not exists (
       select 1 from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id
       where e.id=(animal.payload->>'birth_event_id')::uuid and e.fazenda_id=farm and e.animal_id=animal.mae_id and
         e.dominio='reproducao' and e.deleted_at is null and d.tipo='parto' and d.deleted_at is null
     )) then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_BIRTH_LINK_INVALID');
  end if;
  if item.source_evento_id is not null and (item.source_evento_id::text is distinct from animal.payload->>'birth_event_id' or
      item.source_ref->>'birth_event_id' is distinct from animal.payload->>'birth_event_id') then
    return jsonb_build_object('status','CONFLICT','reason_code','CALF_JOURNEY_ORIGIN_INVALID');
  end if;
  if exists(select 1 from public.eventos e where e.fazenda_id=farm and e.source_task_id=agenda_id and e.dominio=item.dominio and e.deleted_at is null) then
    return jsonb_build_object('status','CONFLICT','reason_code','CALF_JOURNEY_FACT_EXISTS');
  end if;
  current_rank := case milestone when 'pesagem_d7' then 1 when 'pesagem_d30' then 2 else 5 end;
  current_day := (occurred at time zone 'America/Sao_Paulo')::date;
  for prior in select e.occurred_at,e.payload from public.eventos e
    where e.fazenda_id=farm and e.animal_id=animal_id and e.deleted_at is null and ((e.dominio='pesagem' and e.payload->>'fase'='neonatal') or
      (e.payload->>'journey'='cria' and e.payload->>'milestone_key' in ('pesagem_d7','pesagem_d30','pesagem_d90','pesagem_pre_desmame','desmame')))
  loop
    prior_rank := case when prior.payload->>'fase'='neonatal' then 0 else case prior.payload->>'milestone_key' when 'pesagem_d7' then 1 when 'pesagem_d30' then 2 when 'pesagem_d90' then 3 when 'pesagem_pre_desmame' then 4 else 5 end end;
    prior_day := (prior.occurred_at at time zone 'America/Sao_Paulo')::date;
    if prior_rank = current_rank or
       (prior_rank < current_rank and (prior_day > current_day or (prior_day = current_day and
         (case when prior_rank=4 and current_rank=5 then
            prior.payload->>'occurrence_precision' is distinct from 'day' and event_payload->>'occurrence_precision' is distinct from 'day' and prior.occurred_at > occurred
          else prior.payload->>'occurrence_precision' = 'day' or event_payload->>'occurrence_precision' = 'day' or prior.occurred_at >= occurred end)))) or
       (prior_rank > current_rank and (prior_day < current_day or (prior_day = current_day and
         (prior.payload->>'occurrence_precision' = 'day' or event_payload->>'occurrence_precision' = 'day' or prior.occurred_at <= occurred)))) then
      return jsonb_build_object('status','CONFLICT','reason_code','CALF_JOURNEY_CHRONOLOGY_CONFLICT');
    end if;
  end loop;
  if milestone = 'desmame' then
    destination := (event_payload->>'destination_lote_id')::uuid;
    if (p_command#>>'{event,lote_id}')::uuid is distinct from destination then
      return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_LOCATION_INVALID');
    end if;
    if destination is distinct from animal.lote_id then
      if jsonb_typeof(movement) is distinct from 'object' or movement->>'subject_id' is distinct from animal_id::text or
         movement->>'fazenda_id' is distinct from farm::text or movement->>'client_tx_id' is distinct from tx_id::text or
         movement->>'source_task_id' is not null or movement#>>'{payload,weaning_event_id}' is distinct from event_id::text or
         (movement#>>'{payload,client_recorded_at}')::timestamptz is distinct from recorded or
         movement#>>'{payload,occurrence_precision}' is distinct from event_payload->>'occurrence_precision' or
         movement#>>'{payload,occurrence_date}' is distinct from event_payload->>'occurrence_date' or
         movement->>'to_lote_id' is distinct from destination::text or
         movement->>'movement_mode' is distinct from 'operational' or
         (movement->>'occurred_at')::timestamptz is distinct from occurred then
        return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_MOVEMENT_INVALID');
      end if;
      if exists(select 1 from public.animal_lot_movement_receipts r where r.fazenda_id=farm and r.event_id=(movement->>'event_id')::uuid) then
        return jsonb_build_object('status','CONFLICT','reason_code','CALF_JOURNEY_MOVEMENT_ALREADY_EXISTS');
      end if;
      select (e.occurred_at at time zone 'America/Sao_Paulo')::date into last_date from public.eventos e
        where e.id=animal.movement_head_event_id and e.fazenda_id=farm;
      if last_date is not null and last_date >= (occurred at time zone 'America/Sao_Paulo')::date then
        return jsonb_build_object('status','CONFLICT','reason_code','CALF_JOURNEY_MOVEMENT_CHRONOLOGY');
      end if;
      movement_result := public.apply_animal_lot_movement_v1(movement - 'domain' - 'command');
      if movement_result->>'status' is distinct from 'STATE_APPLIED' then
        raise exception using errcode='P1301', message='CALF_JOURNEY_MOVEMENT_NOT_APPLIED';
      end if;
    elsif movement is not null then
      return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_MOVEMENT_INVALID');
    end if;
  elsif movement is not null then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_MOVEMENT_INVALID');
  elsif event_payload->>'occurrence_precision' = 'day' and p_command#>>'{event,lote_id}' is not null then
    -- Current membership alone cannot prove the location of a historical weight.
    return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_LOCATION_UNPROVEN');
  end if;
  insert into public.eventos(id,fazenda_id,dominio,occurred_at,occurred_on,animal_id,lote_id,source_task_id,observacoes,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
  values(event_id,farm,item.dominio,occurred,(occurred at time zone 'America/Sao_Paulo')::date,animal_id,(p_command#>>'{event,lote_id}')::uuid,agenda_id,
    p_command#>>'{event,observacoes}',event_payload,p_command#>>'{event,client_id}',op_id,tx_id,recorded);
  if milestone = 'desmame' then
    insert into public.eventos_nutricao(evento_id,fazenda_id,alimento_nome,quantidade_kg,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
    values(event_id,farm,coalesce(p_command#>>'{detail,alimento_nome}','Desmame'),null,coalesce(p_command#>'{detail,payload}','{}'::jsonb),
      p_command#>>'{detail,client_id}',(p_command#>>'{detail,client_op_id}')::uuid,tx_id,(p_command#>>'{detail,client_recorded_at}')::timestamptz);
    update public.animais set payload=jsonb_set(payload,'{weaning}',jsonb_build_object('completed_at',occurred,'event_id',event_id,'destination_lote_id',destination),true)
      where id=animal_id and fazenda_id=farm;
  else
    insert into public.eventos_pesagem(evento_id,fazenda_id,peso_kg,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
    values(event_id,farm,(p_command#>>'{detail,peso_kg}')::numeric,coalesce(p_command#>'{detail,payload}','{}'::jsonb),
      p_command#>>'{detail,client_id}',(p_command#>>'{detail,client_op_id}')::uuid,tx_id,(p_command#>>'{detail,client_recorded_at}')::timestamptz);
  end if;
  update public.agenda_itens set status='concluido',source_evento_id=event_id,client_id=p_command#>>'{event,client_id}',
    client_op_id=op_id,client_tx_id=tx_id,client_recorded_at=recorded where id=agenda_id and fazenda_id=farm;
  result := jsonb_build_object('status','APPLIED','fazenda_id',farm,'event_id',event_id,'client_op_id',op_id,
    'client_tx_id',tx_id,'movement_receipt',movement_result,'replayed',false);
  insert into public.calf_journey_command_receipts(fazenda_id,event_id,client_op_id,client_tx_id,command,receipt)
    values(farm,event_id,op_id,tx_id,p_command,result);
  return result;
exception
  when sqlstate 'P1301' then return jsonb_build_object('status','CONFLICT','reason_code','CALF_JOURNEY_MOVEMENT_NOT_APPLIED');
  when unique_violation then
    get stacked diagnostics conflict_constraint = constraint_name;
    return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE','constraint',conflict_constraint);
  when foreign_key_violation or check_violation or not_null_violation or data_exception then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_JOURNEY_INPUT_INVALID');
end $$;
alter function public.apply_calf_journey_command_v1(jsonb) owner to rebanhosync_movement_executor;
revoke create on schema public from rebanhosync_movement_executor;
revoke all on function public.apply_calf_journey_command_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_calf_journey_command_v1(jsonb) to authenticated;

grant create on schema public to rebanhosync_movement_executor;
create function public.apply_calf_initial_weight_v1(p_command jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
#variable_conflict use_variable
declare
  farm uuid := (p_command->>'fazenda_id')::uuid;
  event_id uuid := (p_command#>>'{event,id}')::uuid;
  animal_id uuid := (p_command#>>'{event,animal_id}')::uuid;
  op_id uuid := (p_command->>'client_op_id')::uuid;
  tx_id uuid := (p_command->>'client_tx_id')::uuid;
  occurred timestamptz := (p_command#>>'{event,occurred_at}')::timestamptz;
  recorded timestamptz := (p_command#>>'{event,client_recorded_at}')::timestamptz;
  payload jsonb := p_command#>'{event,payload}';
  first_weight boolean := p_command#>>'{event,payload,fase}' = 'neonatal';
  animal public.animais%rowtype;
  previous public.calf_journey_command_receipts%rowtype;
  result jsonb;
begin
  if public.animal_lot_movement_actor_uid_v1() is null or public.has_membership(farm) is not true then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_INITIAL_WEIGHT_FORBIDDEN');
  end if;
  if p_command->>'contract_version' is distinct from '1' or farm is null or event_id is null or animal_id is null or
     op_id is null or tx_id is null or occurred is null or recorded is null or
     p_command#>>'{event,dominio}' is distinct from 'pesagem' or p_command#>>'{event,source_task_id}' is not null or
     p_command#>>'{event,fazenda_id}' is distinct from farm::text or p_command#>>'{detail,fazenda_id}' is distinct from farm::text or
     p_command#>>'{event,client_op_id}' is distinct from op_id::text or p_command#>>'{event,client_tx_id}' is distinct from tx_id::text or
     p_command#>>'{detail,client_tx_id}' is distinct from tx_id::text or p_command#>>'{detail,evento_id}' is distinct from event_id::text or
     p_command#>>'{event,client_id}' is null or p_command#>>'{detail,client_id}' is null or
     p_command#>>'{detail,client_op_id}' is null or p_command#>>'{detail,client_recorded_at}' is null or
     jsonb_typeof(payload) is distinct from 'object' or coalesce(payload->>'fase','') not in ('neonatal','desenvolvimento') or
     (payload->>'fase' = 'desenvolvimento' and (payload->>'journey' is distinct from 'cria' or
       coalesce(payload->>'milestone_key','') not in ('pesagem_d90','pesagem_pre_desmame'))) or
     jsonb_typeof(p_command#>'{detail,peso_kg}') is distinct from 'number' or coalesce((p_command#>>'{detail,peso_kg}')::numeric,0) <= 0 or
     (payload->>'occurrence_precision' is not null and (payload->>'occurrence_precision' <> 'day' or
       payload->>'occurrence_date' is distinct from ((occurred at time zone 'America/Sao_Paulo')::date)::text)) or
     (payload->>'occurrence_precision'='day' and p_command#>>'{event,lote_id}' is not null) then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_INITIAL_WEIGHT_INPUT_INVALID');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':calf-journey-op:' || op_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':calf-journey-event:' || event_id::text,0));
  select * into previous from public.calf_journey_command_receipts r where r.fazenda_id=farm and r.event_id=event_id;
  if found then
    if previous.command is distinct from p_command then return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE'); end if;
    return previous.receipt || jsonb_build_object('replayed',true);
  end if;
  if exists(select 1 from public.calf_journey_command_receipts r where r.fazenda_id=farm and r.client_op_id=op_id) or
     exists(select 1 from public.eventos e where e.id=event_id) then
    return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE');
  end if;
  select * into animal from public.animais a where a.id=animal_id and a.fazenda_id=farm for update;
  if not found or animal.deleted_at is not null or animal.status <> 'ativo' or animal.mae_id is null or
     (animal.payload ? 'neonatal_setup' and jsonb_typeof(animal.payload->'neonatal_setup') not in ('object','null')) or
     payload->>'birth_event_id' is null or payload->>'birth_event_id' is distinct from animal.payload->>'birth_event_id' or
     payload->>'mother_id' is distinct from animal.mae_id::text or
     animal.data_nascimento is null or (occurred at time zone 'America/Sao_Paulo')::date < animal.data_nascimento or
     (occurred at time zone 'America/Sao_Paulo')::date > (clock_timestamp() at time zone 'America/Sao_Paulo')::date or
     (payload->>'occurrence_precision' is null and occurred > clock_timestamp()) or not exists (
       select 1 from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id
       where e.id=(payload->>'birth_event_id')::uuid and e.fazenda_id=farm and e.animal_id=animal.mae_id and
         e.dominio='reproducao' and e.deleted_at is null and d.tipo='parto' and d.deleted_at is null
     ) then return jsonb_build_object('status','REJECTED','reason_code','CALF_INITIAL_WEIGHT_SCOPE_INVALID'); end if;
  if first_weight and (animal.payload#>>'{neonatal_setup,initial_weight_kg}' is not null or
     animal.payload#>>'{neonatal_setup,initial_weight_recorded_at}' is not null or
     exists(select 1 from public.eventos e where e.fazenda_id=farm and e.animal_id=animal_id and e.deleted_at is null and
       e.dominio='pesagem' and e.payload->>'fase'='neonatal' and e.payload->>'birth_event_id'=payload->>'birth_event_id')) then
    return jsonb_build_object('status','CONFLICT','reason_code','CALF_INITIAL_WEIGHT_EXISTS');
  end if;
  if first_weight and exists(select 1 from public.eventos e join public.eventos_pesagem w on w.evento_id=e.id and w.fazenda_id=e.fazenda_id
    where e.fazenda_id=farm and e.animal_id=animal_id and e.dominio='pesagem' and e.deleted_at is null and w.deleted_at is null
      and ((e.occurred_at at time zone 'America/Sao_Paulo')::date < (occurred at time zone 'America/Sao_Paulo')::date or
        ((e.occurred_at at time zone 'America/Sao_Paulo')::date = (occurred at time zone 'America/Sao_Paulo')::date and
          (payload->>'occurrence_precision'='day' or e.payload->>'occurrence_precision'='day' or e.occurred_at <= occurred)))) then
    return jsonb_build_object('status','CONFLICT','reason_code','CALF_INITIAL_WEIGHT_CHRONOLOGY_CONFLICT');
  end if;
  if not first_weight and exists(select 1 from public.eventos e where e.fazenda_id=farm and e.animal_id=animal_id and e.deleted_at is null and
    e.dominio='pesagem' and e.payload->>'milestone_key'=payload->>'milestone_key') then
    return jsonb_build_object('status','CONFLICT','reason_code','CALF_WEIGHT_MILESTONE_EXISTS');
  end if;
  if not first_weight and exists(select 1 from public.eventos e where e.fazenda_id=farm and e.animal_id=animal_id and e.deleted_at is null and
    e.dominio='pesagem' and (case when e.payload->>'fase'='neonatal' then 0 when e.payload->>'milestone_key'='pesagem_d7' then 1
      when e.payload->>'milestone_key'='pesagem_d30' then 2 when e.payload->>'milestone_key'='pesagem_d90' then 3
      when e.payload->>'milestone_key'='pesagem_pre_desmame' then 4 else null end) is not null and
    ((case when e.payload->>'fase'='neonatal' then 0 when e.payload->>'milestone_key'='pesagem_d7' then 1
      when e.payload->>'milestone_key'='pesagem_d30' then 2 when e.payload->>'milestone_key'='pesagem_d90' then 3 else 4 end)
        < (case when payload->>'milestone_key'='pesagem_d90' then 3 else 4 end) and
        (e.occurred_at at time zone 'America/Sao_Paulo')::date >= (occurred at time zone 'America/Sao_Paulo')::date or
     (case when e.payload->>'fase'='neonatal' then 0 when e.payload->>'milestone_key'='pesagem_d7' then 1
      when e.payload->>'milestone_key'='pesagem_d30' then 2 when e.payload->>'milestone_key'='pesagem_d90' then 3 else 4 end)
        > (case when payload->>'milestone_key'='pesagem_d90' then 3 else 4 end) and
        (e.occurred_at at time zone 'America/Sao_Paulo')::date <= (occurred at time zone 'America/Sao_Paulo')::date)) then
    return jsonb_build_object('status','CONFLICT','reason_code','CALF_WEIGHT_CHRONOLOGY_CONFLICT');
  end if;
  if not first_weight and exists(select 1 from public.eventos e where e.fazenda_id=farm and e.animal_id=animal_id and e.deleted_at is null and
    e.dominio='nutricao' and e.payload->>'milestone_key'='desmame' and
    (e.occurred_on < (occurred at time zone 'America/Sao_Paulo')::date or
      (e.occurred_on = (occurred at time zone 'America/Sao_Paulo')::date and
       (payload->>'milestone_key'='pesagem_d90' or (e.payload->>'occurrence_precision' is distinct from 'day' and
        payload->>'occurrence_precision' is distinct from 'day' and e.occurred_at < occurred))))) then
    return jsonb_build_object('status','CONFLICT','reason_code','CALF_WEIGHT_AFTER_WEANING');
  end if;
  insert into public.eventos(id,fazenda_id,dominio,occurred_at,occurred_on,animal_id,lote_id,observacoes,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
    values(event_id,farm,'pesagem',occurred,(occurred at time zone 'America/Sao_Paulo')::date,animal_id,(p_command#>>'{event,lote_id}')::uuid,
      p_command#>>'{event,observacoes}',payload,p_command#>>'{event,client_id}',op_id,tx_id,recorded);
  insert into public.eventos_pesagem(evento_id,fazenda_id,peso_kg,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
    values(event_id,farm,(p_command#>>'{detail,peso_kg}')::numeric,coalesce(p_command#>'{detail,payload}','{}'::jsonb),
      p_command#>>'{detail,client_id}',(p_command#>>'{detail,client_op_id}')::uuid,tx_id,(p_command#>>'{detail,client_recorded_at}')::timestamptz);
  if first_weight then update public.animais a set payload=jsonb_set(a.payload,'{neonatal_setup}',
    (case when jsonb_typeof(a.payload->'neonatal_setup')='object' then a.payload->'neonatal_setup' else '{}'::jsonb end) || jsonb_build_object('initial_weight_kg',(p_command#>>'{detail,peso_kg}')::numeric,
      'initial_weight_recorded_at',recorded,'initial_weight_event_id',event_id),true) where a.id=animal_id and a.fazenda_id=farm; end if;
  result := jsonb_build_object('status','APPLIED','fazenda_id',farm,'event_id',event_id,'client_op_id',op_id,'client_tx_id',tx_id,'replayed',false);
  insert into public.calf_journey_command_receipts(fazenda_id,event_id,client_op_id,client_tx_id,command,receipt)
    values(farm,event_id,op_id,tx_id,p_command,result);
  return result;
exception
  when unique_violation then return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE');
  when foreign_key_violation or check_violation or not_null_violation or data_exception then
    return jsonb_build_object('status','REJECTED','reason_code','CALF_INITIAL_WEIGHT_INPUT_INVALID');
end $$;
alter function public.apply_calf_initial_weight_v1(jsonb) owner to rebanhosync_movement_executor;
revoke create on schema public from rebanhosync_movement_executor;
revoke all on function public.apply_calf_initial_weight_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_calf_initial_weight_v1(jsonb) to authenticated;

grant create on schema public to rebanhosync_movement_executor;
create function public.calf_journey_snapshot_v1(p_farm uuid,p_event uuid,p_animal uuid,p_agenda uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare receipt public.calf_journey_command_receipts%rowtype; movement_id uuid;
begin
  if public.animal_lot_movement_actor_uid_v1() is null or public.has_membership(p_farm) is not true then
    raise exception using errcode='42501', message='CALF_JOURNEY_FORBIDDEN';
  end if;
  select * into receipt from public.calf_journey_command_receipts r where r.fazenda_id=p_farm and r.event_id=p_event;
  movement_id := (receipt.receipt#>>'{movement_receipt,event_id}')::uuid;
  return jsonb_build_object('fazenda_id',p_farm,
    'receipt',case when receipt.event_id is null then null else to_jsonb(receipt) end,
    'event',(select to_jsonb(e) from public.eventos e where e.fazenda_id=p_farm and e.id=p_event),
    'weight',(select to_jsonb(d) from public.eventos_pesagem d where d.fazenda_id=p_farm and d.evento_id=p_event),
    'nutrition',(select to_jsonb(d) from public.eventos_nutricao d where d.fazenda_id=p_farm and d.evento_id=p_event),
    'animal',(select to_jsonb(a) from public.animais a where a.fazenda_id=p_farm and a.id=p_animal),
    'agenda',(select to_jsonb(a) from public.agenda_itens a where a.fazenda_id=p_farm and a.id=p_agenda),
    'movement_event',(select to_jsonb(e) from public.eventos e where e.fazenda_id=p_farm and e.id=movement_id),
    'movement_detail',(select to_jsonb(d) from public.eventos_movimentacao d where d.fazenda_id=p_farm and d.evento_id=movement_id));
end $$;
alter function public.calf_journey_snapshot_v1(uuid,uuid,uuid,uuid) owner to rebanhosync_movement_executor;
revoke create on schema public from rebanhosync_movement_executor;
revoke all on function public.calf_journey_snapshot_v1(uuid,uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.calf_journey_snapshot_v1(uuid,uuid,uuid,uuid) to authenticated;

-- The existing movement RPC writes its occurrence as client_recorded_at.
-- For a linked weaning movement, preserve the separately captured client
-- recording time from its immutable command payload; server_received_at stays
-- the independent server clock. No existing fact is rewritten.
create function public.calf_weaning_movement_recorded_at_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$
declare parent public.eventos%rowtype;
begin
  if tg_table_name='eventos' then
    if new.dominio='movimentacao' and new.payload->>'journey'='cria' and
       ((new.payload->>'milestone_key'='desmame' and new.payload->>'weaning_event_id' is not null) or
        (new.payload->>'milestone_key'='lote_inicial' and new.payload->>'occurrence_precision'='day')) and
       new.payload->>'client_recorded_at' is not null then
      new.client_recorded_at := (new.payload->>'client_recorded_at')::timestamptz;
      new.occurred_on := (new.occurred_at at time zone 'America/Sao_Paulo')::date;
    end if;
  else
    select * into parent from public.eventos e where e.id=new.evento_id and e.fazenda_id=new.fazenda_id;
    if found and parent.dominio='movimentacao' and parent.payload->>'journey'='cria' and
       parent.payload->>'milestone_key'='desmame' and parent.payload->>'weaning_event_id' is not null and
       parent.payload->>'client_recorded_at' is not null then
      new.client_recorded_at := parent.client_recorded_at;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.calf_weaning_movement_recorded_at_v1() from public, anon, authenticated, service_role;
create trigger calf_weaning_movement_event_time before insert on public.eventos
  for each row execute function public.calf_weaning_movement_recorded_at_v1();
create trigger calf_weaning_movement_detail_time before insert on public.eventos_movimentacao
  for each row execute function public.calf_weaning_movement_recorded_at_v1();

-- V3 neonatal execution is admitted through the ordinary sanitary transaction,
-- but its date and birth origin must also be checked at the authoritative write.
create function public.guard_neonatal_sanitary_chronology_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare a public.sanitario_agenda_v2%rowtype; calf public.animais%rowtype; day date;
begin
  if new.dominio <> 'sanitario' or new.source_sanitario_agenda_v2_id is null then return new; end if;
  select * into a from public.sanitario_agenda_v2 where id=new.source_sanitario_agenda_v2_id and fazenda_id=new.fazenda_id;
  if not found or a.metadata->>'journey' is distinct from 'cria' or a.metadata->>'source' is distinct from 'evento_parto' or
     a.metadata->>'milestone_key' not in ('cura_umbigo','revisao_neonatal') then return new; end if;
  select * into calf from public.animais where id=new.animal_id and fazenda_id=new.fazenda_id and deleted_at is null;
  day := (new.occurred_at at time zone 'America/Sao_Paulo')::date;
  if not found or calf.data_nascimento is null or calf.mae_id::text is distinct from a.metadata->>'mother_id' or
     calf.payload->>'birth_event_id' is distinct from a.metadata->>'birth_event_id' or
     (select count(*) from public.sanitario_agenda_animais_v2 aa where aa.agenda_id=a.id and aa.fazenda_id=new.fazenda_id) <> 1 or
     not exists(select 1 from public.sanitario_agenda_animais_v2 aa where aa.agenda_id=a.id and aa.fazenda_id=new.fazenda_id and aa.animal_id=calf.id) or
     day < calf.data_nascimento or day > (clock_timestamp() at time zone 'America/Sao_Paulo')::date or
     (new.payload->>'occurrence_precision' is null and new.occurred_at > clock_timestamp()) or
     (new.payload->>'occurrence_precision' is not null and (new.payload->>'occurrence_precision' <> 'day' or new.payload->>'occurrence_date' is distinct from day::text)) or
     not exists (select 1 from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id
       where e.id::text=a.metadata->>'birth_event_id' and e.fazenda_id=new.fazenda_id and e.animal_id=calf.mae_id
         and e.dominio='reproducao' and e.deleted_at is null and d.tipo='parto' and d.deleted_at is null) then
    raise exception using errcode='23514', message='NEONATAL_SANITARY_ORIGIN_OR_DATE_INVALID';
  end if;
  return new;
end $$;
revoke all on function public.guard_neonatal_sanitary_chronology_v1() from public, anon, authenticated, service_role;
create trigger neonatal_sanitary_chronology_guard before insert on public.eventos
  for each row execute function public.guard_neonatal_sanitary_chronology_v1();

-- A coordinated client cutover is required: old generic writers must not
-- bypass the transaction. Existing queued and historical facts are untouched.
create function public.guard_calf_journey_command_v1() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
declare controlled boolean := false; old_control boolean := false; new_control boolean := false;
begin
  if current_user not in ('authenticated','anon','service_role') then return new; end if;
  if tg_table_name = 'eventos' then
    controlled := (new.payload->>'fase' in ('neonatal','desenvolvimento') and new.dominio='pesagem') or
      (new.payload->>'journey' = 'cria' and new.payload->>'milestone_key' in ('pesagem_d7','pesagem_d30','desmame'));
    if new.source_task_id is not null then
      controlled := controlled or exists(select 1 from public.agenda_itens a where a.id=new.source_task_id and a.fazenda_id=new.fazenda_id and
        coalesce(a.payload->>'milestone_key',a.source_ref->>'milestone_key',a.tipo) in ('pesagem_d7','pesagem_d30','desmame'));
    end if;
    if tg_op = 'UPDATE' then
      controlled := controlled or (old.payload->>'fase' in ('neonatal','desenvolvimento') and old.dominio='pesagem') or
        (old.payload->>'journey' = 'cria' and old.payload->>'milestone_key' in ('pesagem_d7','pesagem_d30','desmame'));
    end if;
  elsif tg_table_name = 'agenda_itens' then
    new_control := coalesce(coalesce(new.payload->>'milestone_key',new.source_ref->>'milestone_key',new.tipo) in ('pesagem_d7','pesagem_d30','desmame'),false);
    if tg_op = 'INSERT' then
      controlled := new_control and new.status = 'concluido';
    else
      old_control := coalesce(coalesce(old.payload->>'milestone_key',old.source_ref->>'milestone_key',old.tipo) in ('pesagem_d7','pesagem_d30','desmame'),false);
      controlled := (old_control or new_control) and (
        old_control is distinct from new_control or old.tipo is distinct from new.tipo or old.dominio is distinct from new.dominio or
        old.animal_id is distinct from new.animal_id or old.fazenda_id is distinct from new.fazenda_id or
        old.payload is distinct from new.payload or old.source_ref is distinct from new.source_ref or
        old.source_evento_id is distinct from new.source_evento_id or
        (new.status = 'concluido' and old.status is distinct from new.status));
    end if;
  end if;
  if controlled then raise exception using errcode='42501', message='CALF_JOURNEY_COMMAND_REQUIRED'; end if;
  return new;
end $$;
revoke all on function public.guard_calf_journey_command_v1() from public, anon, authenticated, service_role;
create trigger calf_journey_event_guard before insert or update on public.eventos
  for each row execute function public.guard_calf_journey_command_v1();
create trigger calf_journey_agenda_guard before insert or update on public.agenda_itens
  for each row execute function public.guard_calf_journey_command_v1();

create function public.guard_calf_initial_weight_projection_v1() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$
declare old_setup jsonb; new_setup jsonb; key text;
begin
  if current_user not in ('authenticated','anon','service_role') then return new; end if;
  old_setup := case when jsonb_typeof(old.payload->'neonatal_setup')='object' then old.payload->'neonatal_setup' else '{}'::jsonb end;
  if not new.payload ? 'neonatal_setup' then
    if old_setup <> '{}'::jsonb then new.payload := jsonb_set(new.payload,'{neonatal_setup}',old_setup,true); end if;
    return new;
  end if;
  if jsonb_typeof(new.payload->'neonatal_setup') is distinct from 'object' then
    if old_setup <> '{}'::jsonb then raise exception using errcode='42501', message='CALF_INITIAL_WEIGHT_PROTECTED'; end if;
    return new;
  end if;
  new_setup := new.payload->'neonatal_setup';
  foreach key in array array['initial_weight_kg','initial_weight_recorded_at','initial_weight_event_id'] loop
    if new_setup ? key then
      if old_setup->>key is distinct from new_setup->>key then raise exception using errcode='42501', message='CALF_INITIAL_WEIGHT_PROTECTED'; end if;
    elsif old_setup ? key then
      new_setup := new_setup || jsonb_build_object(key,old_setup->key);
    end if;
  end loop;
  new.payload := jsonb_set(new.payload,'{neonatal_setup}',new_setup,true);
  return new;
end $$;
revoke all on function public.guard_calf_initial_weight_projection_v1() from public, anon, authenticated, service_role;
create trigger calf_initial_weight_projection_guard before update on public.animais
  for each row execute function public.guard_calf_initial_weight_projection_v1();

-- The older movement RPC remains available to compatible clients. Once a calf
-- has a weaning fact, a later operational projection must not install a
-- movement which factually predates weaning or the current movement head.
-- History-only movements do not update the animal head and remain unaffected.
create function public.guard_weaned_calf_movement_chronology_v1() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
declare next_event public.eventos%rowtype; prior record; next_day date; prior_day date;
begin
  if new.movement_head_event_id is not distinct from old.movement_head_event_id or
     new.movement_head_event_id is null or not exists (
       select 1 from public.eventos e where e.fazenda_id=new.fazenda_id and e.animal_id=new.id and e.deleted_at is null
         and e.dominio='nutricao' and e.payload->>'journey'='cria' and e.payload->>'procedimento'='desmame'
     ) then return new; end if;
  select * into next_event from public.eventos e where e.id=new.movement_head_event_id and e.fazenda_id=new.fazenda_id and e.animal_id=new.id;
  if not found then raise exception using errcode='23514', message='CALF_MOVEMENT_HEAD_UNAVAILABLE'; end if;
  next_day := (next_event.occurred_at at time zone 'America/Sao_Paulo')::date;
  for prior in select e.occurred_at,e.payload from public.eventos e where e.fazenda_id=new.fazenda_id and e.animal_id=new.id and e.deleted_at is null
    and (e.id=old.movement_head_event_id or (e.dominio='nutricao' and e.payload->>'journey'='cria' and e.payload->>'procedimento'='desmame'))
  loop
    prior_day := (prior.occurred_at at time zone 'America/Sao_Paulo')::date;
    if next_day < prior_day or (next_day = prior_day and (next_event.payload->>'occurrence_precision' = 'day' or
        prior.payload->>'occurrence_precision' = 'day' or next_event.occurred_at <= prior.occurred_at)) then
      raise exception using errcode='23514', message='CALF_MOVEMENT_CHRONOLOGY_CONFLICT';
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.guard_weaned_calf_movement_chronology_v1() from public, anon, authenticated, service_role;
create trigger calf_weaned_movement_chronology_guard before update of movement_head_event_id on public.animais
  for each row execute function public.guard_weaned_calf_movement_chronology_v1();
