-- J10 forward-only candidate: coordinated cutover required; no automatic legacy conversion.
alter table public.lotes add column pasture_movement_version bigint not null default 0;

create function public.bump_lot_pasture_movement_version()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'INSERT' then
    if new.pasture_movement_version <> 0 then raise exception 'LOT_PASTURE_VERSION_MANAGED'; end if;
    return new;
  end if;
  if new.pasto_id is distinct from old.pasto_id then
    if current_user in ('authenticated', 'anon', 'service_role') then
      raise exception using errcode = '42501', message = 'GENERIC_LOT_PASTURE_WRITER_DISABLED';
    end if;
    new.pasture_movement_version := old.pasture_movement_version + 1;
  elsif new.pasture_movement_version is distinct from old.pasture_movement_version then
    raise exception 'LOT_PASTURE_VERSION_MANAGED';
  end if;
  return new;
end;
$$;
create trigger lot_pasture_movement_version_guard before insert or update on public.lotes
for each row execute function public.bump_lot_pasture_movement_version();

create function public.guard_generic_lot_pasture_fact_v1()
returns trigger language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if current_user in ('authenticated', 'anon', 'service_role')
     and new.dominio = 'movimentacao' and new.animal_id is null
     and (new.corrige_evento_id is null or new.lote_id is null or not exists (
       select 1 from public.eventos original where original.id = new.corrige_evento_id
         and original.fazenda_id = new.fazenda_id and original.dominio = 'movimentacao'
         and original.animal_id is null and original.lote_id = new.lote_id)) then
    raise exception using errcode = '42501', message = 'GENERIC_LOT_PASTURE_WRITER_DISABLED';
  end if;
  return new;
end;
$$;
create trigger lot_pasture_generic_fact_guard before insert on public.eventos
for each row execute function public.guard_generic_lot_pasture_fact_v1();

create function public.guard_generic_lot_pasture_detail_v1()
returns trigger language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if current_user in ('authenticated', 'anon', 'service_role') and
     exists (select 1 from public.eventos e where e.id = new.evento_id and e.fazenda_id = new.fazenda_id
       and e.dominio = 'movimentacao' and e.animal_id is null
       and ((new.from_lote_id is not null and new.from_lote_id = new.to_lote_id)
         or (e.lote_id is not null and (new.from_lote_id = e.lote_id or new.to_lote_id = e.lote_id)))
       and (new.from_pasto_id is not null or new.to_pasto_id is not null)
       and not exists (select 1 from public.eventos_movimentacao original
         where original.evento_id = e.corrige_evento_id and original.fazenda_id = e.fazenda_id
           and original.from_lote_id is not distinct from new.from_lote_id
           and original.to_lote_id is not distinct from new.to_lote_id
           and original.from_pasto_id is not distinct from new.from_pasto_id
           and original.to_pasto_id is not distinct from new.to_pasto_id)) then
    raise exception using errcode = '42501', message = 'GENERIC_LOT_PASTURE_WRITER_DISABLED';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_generic_lot_pasture_detail_v1() from public, anon, authenticated, service_role;
create trigger lot_pasture_generic_detail_guard before insert or update on public.eventos_movimentacao
for each row execute function public.guard_generic_lot_pasture_detail_v1();

create function public.guard_generic_lot_pasture_occupancy_v1()
returns trigger language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if current_user in ('authenticated', 'anon', 'service_role') then
    raise exception using errcode = '42501', message = 'GENERIC_LOT_PASTURE_WRITER_DISABLED';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.guard_generic_lot_pasture_occupancy_v1() from public, anon, authenticated, service_role;
create trigger lot_pasture_generic_occupancy_guard before insert or update or delete on public.pasto_ocupacoes
for each row execute function public.guard_generic_lot_pasture_occupancy_v1();

create table public.lot_pasture_movement_receipts (
  fazenda_id uuid not null references public.fazendas(id),
  event_id uuid not null,
  client_op_id uuid not null,
  client_tx_id uuid not null,
  command jsonb not null,
  receipt jsonb not null,
  primary key (fazenda_id, event_id),
  unique (fazenda_id, client_op_id)
);
alter table public.lot_pasture_movement_receipts enable row level security;
create policy lot_pasture_receipt_select on public.lot_pasture_movement_receipts for select to authenticated, rebanhosync_movement_executor
using (public.role_in_fazenda(fazenda_id, array['owner','manager']::public.farm_role_enum[]));
create policy lot_pasture_receipt_insert on public.lot_pasture_movement_receipts for insert to rebanhosync_movement_executor
with check (public.role_in_fazenda(fazenda_id, array['owner','manager']::public.farm_role_enum[]));
revoke all on public.lot_pasture_movement_receipts from public, anon, authenticated, service_role;
grant select on public.lot_pasture_movement_receipts to authenticated;
grant select, insert on public.lot_pasture_movement_receipts to rebanhosync_movement_executor;
grant usage, create on schema public to rebanhosync_movement_executor;
grant select on public.pastos, public.pasto_ocupacoes to rebanhosync_movement_executor;
grant update (pasto_id) on public.lotes to rebanhosync_movement_executor;
grant insert (fazenda_id,pasto_id,lote_id,entrada_em,entrada_evento_id,animais_inicio,client_id,client_op_id,client_tx_id,client_recorded_at)
  on public.pasto_ocupacoes to rebanhosync_movement_executor;
grant update (status,saida_em,saida_evento_id,animais_fim) on public.pasto_ocupacoes to rebanhosync_movement_executor;
create policy lot_pasture_executor_update on public.lotes for update to rebanhosync_movement_executor
using (public.role_in_fazenda(fazenda_id, array['owner','manager']::public.farm_role_enum[]))
with check (public.role_in_fazenda(fazenda_id, array['owner','manager']::public.farm_role_enum[]));
create policy lot_pasture_executor_occupancy on public.pasto_ocupacoes for all to rebanhosync_movement_executor
using (public.role_in_fazenda(fazenda_id, array['owner','manager']::public.farm_role_enum[]))
with check (public.role_in_fazenda(fazenda_id, array['owner','manager']::public.farm_role_enum[]));

create function public.apply_lot_pasture_movement_v1(p_command jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  farm uuid := (p_command->>'fazenda_id')::uuid;
  lot_id uuid := (p_command->>'lote_id')::uuid;
  v_event uuid := (p_command->>'event_id')::uuid;
  op_id uuid := (p_command->>'client_op_id')::uuid;
  tx_id uuid := (p_command->>'client_tx_id')::uuid;
  origin uuid := (p_command->>'from_pasto_id')::uuid;
  destination uuid := (p_command->>'to_pasto_id')::uuid;
  occurred timestamptz := (p_command->>'occurred_at')::timestamptz;
  expected bigint := (p_command->>'expected_version')::bigint;
  lot public.lotes%rowtype;
  previous public.lot_pasture_movement_receipts%rowtype;
  open_occupation public.pasto_ocupacoes%rowtype;
  animal_count integer;
  result jsonb;
  result_status text := 'STATE_APPLIED';
  result_reason text;
begin
  if public.animal_lot_movement_actor_uid_v1() is null or not public.role_in_fazenda(farm, array['owner','manager']::public.farm_role_enum[]) then
    return jsonb_build_object('status','REJECTED','reason_code','LOT_PASTURE_FORBIDDEN');
  end if;
  if lot_id is null or v_event is null or op_id is null or tx_id is null or occurred is null or expected is null
     or not (p_command ? 'from_pasto_id') or not (p_command ? 'to_pasto_id') then
    return jsonb_build_object('status','REJECTED','reason_code','LOT_PASTURE_INPUT_INVALID');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':lot-pasture-op:' || op_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(farm::text || ':lot-pasture:' || v_event::text, 0));
  select * into previous from public.lot_pasture_movement_receipts r where r.fazenda_id=farm and r.event_id=v_event;
  if found then
    if previous.command is distinct from p_command then
      return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE');
    end if;
    return previous.receipt || jsonb_build_object('replayed',true);
  end if;
  if exists(select 1 from public.lot_pasture_movement_receipts r where r.fazenda_id=farm and r.client_op_id=op_id)
     or exists(select 1 from public.eventos e where e.id=v_event) then
    return jsonb_build_object('status','CONFLICT','reason_code','IDENTITY_DIVERGENCE');
  end if;
  if origin is not distinct from destination then
    return jsonb_build_object('status','REJECTED','reason_code','LOT_PASTURE_INPUT_INVALID');
  end if;
  select * into lot from public.lotes l where l.id=lot_id and l.fazenda_id=farm for update;
  if not found or lot.deleted_at is not null or lot.status <> 'ativo' then
    return jsonb_build_object('status','REJECTED','reason_code','LOT_PASTURE_LOT_INVALID');
  end if;
  if (origin is not null and not exists(select 1 from public.pastos p where p.id=origin and p.fazenda_id=farm))
     or (destination is not null and not exists(select 1 from public.pastos p where p.id=destination and p.fazenda_id=farm and p.deleted_at is null)) then
    return jsonb_build_object('status','REJECTED','reason_code','LOT_PASTURE_DESTINATION_INVALID');
  end if;
  if lot.pasture_movement_version <> expected or lot.pasto_id is distinct from origin then
    result_status := 'PROJECTION_CONFLICT';
    result_reason := 'LOT_PASTURE_SNAPSHOT_CHANGED';
  end if;
  if result_status = 'STATE_APPLIED' then
    select * into open_occupation from public.pasto_ocupacoes o
      where o.fazenda_id=farm and o.lote_id=lot_id and o.status='aberta' and o.deleted_at is null for update;
    if open_occupation.id is not null and open_occupation.pasto_id is distinct from origin then
      result_status := 'PROJECTION_CONFLICT';
      result_reason := 'LOT_PASTURE_OCCUPANCY_CONFLICT';
    elsif open_occupation.id is not null and occurred < open_occupation.entrada_em then
      result_status := 'PROJECTION_CONFLICT';
      result_reason := 'LOT_PASTURE_OCCUPANCY_TIME_CONFLICT';
    end if;
  end if;
  select count(*)::integer into animal_count from public.animais a
    where a.fazenda_id=farm and a.lote_id=lot_id and a.status='ativo' and a.deleted_at is null;
  insert into public.eventos (id,fazenda_id,dominio,occurred_at,lote_id,observacoes,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
    values(v_event,farm,'movimentacao',occurred,lot_id,'Movimentacao de lote entre pastos','{"tipo_movimentacao":"lote_pasto"}'::jsonb,'lot-pasture-v1',op_id,tx_id,occurred);
  insert into public.eventos_movimentacao(evento_id,fazenda_id,from_lote_id,to_lote_id,from_pasto_id,to_pasto_id,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
    values(v_event,farm,lot_id,lot_id,origin,destination,'{"tipo_movimentacao":"lote_pasto"}'::jsonb,'lot-pasture-v1',op_id,tx_id,occurred);
  if result_status = 'STATE_APPLIED' then
    update public.lotes set pasto_id=destination where id=lot_id and fazenda_id=farm;
    if open_occupation.id is not null then
      update public.pasto_ocupacoes set status='fechada',saida_em=occurred,saida_evento_id=v_event,animais_fim=animal_count
        where id=open_occupation.id and fazenda_id=farm;
    end if;
    if destination is not null then
      insert into public.pasto_ocupacoes(fazenda_id,pasto_id,lote_id,entrada_em,entrada_evento_id,animais_inicio,client_id,client_op_id,client_tx_id,client_recorded_at)
        values(farm,destination,lot_id,occurred,v_event,animal_count,'lot-pasture-v1',gen_random_uuid(),tx_id,occurred);
    end if;
  end if;
  result := jsonb_build_object('status',result_status,'reason_code',result_reason,'fazenda_id',farm,'event_id',v_event,'client_op_id',op_id,'client_tx_id',tx_id,'lote_id',lot_id,'version_after',(lot.pasture_movement_version + case when result_status = 'STATE_APPLIED' then 1 else 0 end)::text,'replayed',false);
  insert into public.lot_pasture_movement_receipts(fazenda_id,event_id,client_op_id,client_tx_id,command,receipt)
    values(farm,v_event,op_id,tx_id,p_command,result);
  return result;
end;
$$;
alter function public.apply_lot_pasture_movement_v1(jsonb) owner to rebanhosync_movement_executor;
revoke create on schema public from rebanhosync_movement_executor;
revoke all on function public.apply_lot_pasture_movement_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_lot_pasture_movement_v1(jsonb) to authenticated;

-- A single statement captures the lot, all occupancy rows and the command fact at one MVCC snapshot.
grant create on schema public to rebanhosync_movement_executor;
create function public.lot_pasture_reconciliation_snapshot_v1(p_farm uuid, p_lot uuid, p_event uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  select jsonb_build_object(
    'fazenda_id', p_farm,
    'lote', (select to_jsonb(l) || jsonb_build_object('pasture_movement_version',l.pasture_movement_version::text) from public.lotes l where l.fazenda_id=p_farm and l.id=p_lot),
    'ocupacoes', coalesce((select jsonb_agg(to_jsonb(o) order by o.id) from public.pasto_ocupacoes o where o.fazenda_id=p_farm and o.lote_id=p_lot), '[]'::jsonb),
    'evento', (select to_jsonb(e) from public.eventos e where e.fazenda_id=p_farm and e.id=p_event),
    'detalhe', (select to_jsonb(d) from public.eventos_movimentacao d where d.fazenda_id=p_farm and d.evento_id=p_event),
    'recibo', (select to_jsonb(r) from public.lot_pasture_movement_receipts r where r.fazenda_id=p_farm and r.event_id=p_event)
  )
  where auth.uid() is not null
    and public.has_membership(p_farm);
$$;
alter function public.lot_pasture_reconciliation_snapshot_v1(uuid,uuid,uuid) owner to rebanhosync_movement_executor;
revoke create on schema public from rebanhosync_movement_executor;
revoke all on function public.lot_pasture_reconciliation_snapshot_v1(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.lot_pasture_reconciliation_snapshot_v1(uuid,uuid,uuid) to authenticated;

-- Current location and open occupancy share one statement snapshot; factual history remains in events.
create function public.lot_pasture_current_snapshot_v1(p_farm uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog as $$
  select jsonb_build_object(
    'fazenda_id', p_farm,
    'lotes', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('pasture_movement_version',l.pasture_movement_version::text) order by l.id) from public.lotes l where l.fazenda_id = p_farm), '[]'::jsonb),
    'ocupacoes', coalesce((select jsonb_agg(to_jsonb(o) order by o.id) from public.pasto_ocupacoes o where o.fazenda_id = p_farm and o.status = 'aberta' and o.deleted_at is null), '[]'::jsonb)
  ) where auth.uid() is not null and public.has_membership(p_farm);
$$;
revoke all on function public.lot_pasture_current_snapshot_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.lot_pasture_current_snapshot_v1(uuid) to authenticated;
