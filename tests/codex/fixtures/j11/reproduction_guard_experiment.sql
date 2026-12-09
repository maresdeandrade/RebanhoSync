-- Reproductive facts must be admitted as one authorized transaction.
-- Direct SQL by privileged database administrators is outside the API boundary.
create or replace function public.guard_reproduction_command_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if current_user not in ('postgres', 'supabase_admin') then
    if tg_table_name = 'eventos_reproducao'
       or (tg_table_name = 'eventos' and new.dominio = 'reproducao') then
      raise exception 'REPRODUCTION_COMMAND_REQUIRED' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger guard_reproduction_event_command_v1
before insert on public.eventos
for each row execute function public.guard_reproduction_command_v1();

create trigger guard_reproduction_detail_command_v1
before insert on public.eventos_reproducao
for each row execute function public.guard_reproduction_command_v1();
