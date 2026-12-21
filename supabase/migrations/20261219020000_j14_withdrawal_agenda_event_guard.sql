-- A stale client must not create a new fact from a task cancelled by withdrawal.
-- Existing facts remain untouched; an already-persisted identity can still replay.
create function public.guard_withdrawal_agenda_event() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.source_task_id is null then return new; end if;
  if exists(select 1 from public.eventos e where e.id=new.id and e.fazenda_id=new.fazenda_id) then return new; end if;
  -- Match withdrawal's animal-before-task lock order before checking the task.
  if new.animal_id is not null then
    perform 1 from public.animais a where a.id=new.animal_id and a.fazenda_id=new.fazenda_id for key share;
  end if;
  perform 1 from public.agenda_itens a where a.id=new.source_task_id and a.fazenda_id=new.fazenda_id for update;
  if exists(select 1 from public.animal_withdrawal_agenda_receipts r
    where r.fazenda_id=new.fazenda_id and r.agenda_id=new.source_task_id and r.kind='common') then
    raise exception 'WITHDRAWAL_AGENDA_EVENT_CONFLICT' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.guard_withdrawal_agenda_event() from public,anon,authenticated,service_role;
create trigger withdrawal_agenda_event_guard before insert on public.eventos
  for each row execute function public.guard_withdrawal_agenda_event();
