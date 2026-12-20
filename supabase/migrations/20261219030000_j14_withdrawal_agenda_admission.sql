-- Serialize new pending intentions with physical withdrawal. No existing row is
-- backfilled, and completed intentions and factual history are left untouched.
create function public.guard_withdrawn_animal_agenda_admission() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare animal_status public.animais.status%type;
begin
  -- BEFORE triggers precede RLS WITH CHECK. Do not disclose animal status to
  -- a caller that cannot write in this farm; the existing RLS rejects it.
  if current_setting('role',true)='authenticated' and not coalesce(public.has_membership(new.fazenda_id),false) then
    return new;
  end if;
  if tg_table_name='agenda_itens' then
    if new.animal_id is null or new.status<>'agendado' or new.deleted_at is not null then return new; end if;
    -- An already persisted identity is handled by the existing replay/unique path.
    if tg_op='INSERT' and exists(select 1 from public.agenda_itens a where a.id=new.id and a.fazenda_id=new.fazenda_id) then return new; end if;
  else
    if new.planned_status<>'planejado' then return new; end if;
    if tg_op='INSERT' and exists(select 1 from public.sanitario_agenda_animais_v2 p
      where p.agenda_id=new.agenda_id and p.animal_id=new.animal_id and p.fazenda_id=new.fazenda_id) then return new; end if;
  end if;
  -- Withdrawal takes FOR UPDATE on this row before changing the animal and
  -- cancelling/dispensing pending intentions. The lock gives either ordering a
  -- single committed outcome rather than admitting a stale intention afterward.
  select a.status into animal_status from public.animais a
    where a.id=new.animal_id and a.fazenda_id=new.fazenda_id for share;
  if animal_status='retirado' then
    raise exception 'WITHDRAWN_ANIMAL_AGENDA_CONFLICT' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.guard_withdrawn_animal_agenda_admission() from public,anon,authenticated,service_role;
create trigger withdrawn_animal_agenda_admission_guard
  before insert or update of animal_id,fazenda_id,status,deleted_at on public.agenda_itens
  for each row execute function public.guard_withdrawn_animal_agenda_admission();
create trigger withdrawn_animal_sanitary_admission_guard
  before insert or update of animal_id,fazenda_id,agenda_id,planned_status on public.sanitario_agenda_animais_v2
  for each row execute function public.guard_withdrawn_animal_agenda_admission();
