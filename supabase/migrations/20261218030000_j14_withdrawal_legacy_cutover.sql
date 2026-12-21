-- Block ambiguous legacy link closures at the authoritative boundary. A
-- physical removal can only be installed through the trusted atomic writer.
create function public.guard_j14_withdrawal_intent()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
declare
  physical jsonb;
begin
  if old.status = 'ativo' and new.status = 'encerrado'
     and new.motivo_saida in ('retirada_sociedade', 'encerramento_sociedade') then
    physical := new.payload->'physicalRemoval';
    if jsonb_typeof(physical) is distinct from 'boolean' then
      raise exception 'WITHDRAWAL_LEGACY_REVIEW_REQUIRED' using errcode='22023';
    end if;
    if new.payload ? 'legacyExpectedBefore' then
      if to_jsonb(old) is distinct from new.payload->'legacyExpectedBefore' then
        raise exception 'WITHDRAWAL_LEGACY_STALE' using errcode='40001';
      end if;
      new.payload := new.payload - 'legacyExpectedBefore';
    end if;
    if (physical = 'true'::jsonb or new.motivo_saida='encerramento_sociedade')
       and current_setting('role', true) is distinct from 'service_role' then
      raise exception 'WITHDRAWAL_ATOMIC_COMMAND_REQUIRED' using errcode='42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.guard_j14_withdrawal_intent() from public, anon, authenticated;
create trigger guard_j14_withdrawal_intent before update on public.sociedade_animais
  for each row execute function public.guard_j14_withdrawal_intent();

create table public.society_closure_receipts (
  fazenda_id uuid not null references public.fazendas(id),
  client_tx_id uuid not null,
  actor_user_id uuid not null references auth.users(id),
  command jsonb not null,
  result jsonb not null,
  primary key(fazenda_id, client_tx_id)
);
alter table public.society_closure_receipts enable row level security;
revoke all on public.society_closure_receipts from public, anon, authenticated;

create function public.internal_society_closure_v1(actor_user_id uuid, command jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
#variable_conflict use_variable
declare
  farm uuid := (command->>'fazenda_id')::uuid;
  tx uuid := (command->>'client_tx_id')::uuid;
  society_id uuid := (command->>'society_id')::uuid;
  end_date date := (command->>'data_fim')::date;
  links jsonb := command->'links';
  prior public.society_closure_receipts%rowtype;
  society public.sociedades_pecuarias%rowtype;
  item jsonb;
  entry public.sociedade_animais%rowtype;
  answer jsonb;
begin
  if current_setting('role',true) is distinct from 'service_role' then raise exception 'SOCIETY_SERVICE_REQUIRED' using errcode='42501'; end if;
  if farm is null or tx is null or society_id is null or end_date is null or jsonb_typeof(links) is distinct from 'array'
     or jsonb_array_length(links)>500 or (select count(distinct e->>'id') from jsonb_array_elements(links) e)<>jsonb_array_length(links)
     or (select count(distinct e->>'client_op_id') from jsonb_array_elements(links) e)<>jsonb_array_length(links)
     or command->>'society_op_id' is null or nullif(btrim(command->>'client_id'),'') is null
     or exists(select 1 from jsonb_array_elements(links) e where e->>'client_op_id'=command->>'society_op_id')
     then raise exception 'SOCIETY_COMMAND_INVALID' using errcode='22023'; end if;
  if not exists(select 1 from public.user_fazendas m join public.fazendas f on f.id=m.fazenda_id
    where m.user_id=actor_user_id and m.fazenda_id=farm and m.deleted_at is null and f.deleted_at is null and m.role in ('owner','manager'))
    then raise exception 'SOCIETY_FORBIDDEN' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('j14-transaction:'||farm::text||':'||tx::text,0));
  if exists(select 1 from public.animal_withdrawal_batch_receipts r where r.fazenda_id=farm and r.client_tx_id=tx) then
    raise exception 'SOCIETY_IDENTITY_CONFLICT' using errcode='23505'; end if;
  perform pg_advisory_xact_lock(hashtextextended('society-close:'||farm::text||':'||tx::text,0));
  select r.* into prior from public.society_closure_receipts r where r.fazenda_id=farm and r.client_tx_id=tx;
  if found then
    if prior.actor_user_id is distinct from actor_user_id or prior.command is distinct from command then
      raise exception 'SOCIETY_IDENTITY_CONFLICT' using errcode='23505'; end if;
    return prior.result||jsonb_build_object('replayed',true);
  end if;
  select s.* into society from public.sociedades_pecuarias s where s.id=society_id and s.fazenda_id=farm for update;
  if not found or society.deleted_at is not null or society.status<>'ativa' then raise exception 'SOCIETY_CONFLICT' using errcode='40001'; end if;
  if exists(select 1 from public.sociedade_animais l where l.fazenda_id=farm and l.sociedade_id=society_id and l.status='ativo' and l.deleted_at is null
      and not exists(select 1 from jsonb_array_elements(links) e where e->>'id'=l.id::text)) then
    raise exception 'SOCIETY_INCOMPLETE' using errcode='40001'; end if;
  for item in select value from jsonb_array_elements(links) order by value->>'id' loop
    if item->>'id' is null or item->>'client_op_id' is null or item->>'data_saida' is distinct from end_date::text
       or item->>'motivo_saida' is distinct from 'encerramento_sociedade' or item#>'{payload,physicalRemoval}' is distinct from 'false'::jsonb then
      raise exception 'SOCIETY_COMMAND_INVALID' using errcode='22023'; end if;
    select l.* into entry from public.sociedade_animais l where l.id=(item->>'id')::uuid and l.fazenda_id=farm and l.sociedade_id=society_id for update;
    if not found or entry.status<>'ativo' or entry.deleted_at is not null then raise exception 'SOCIETY_CONFLICT' using errcode='40001'; end if;
    update public.sociedade_animais l set status='encerrado',data_saida=end_date,motivo_saida='encerramento_sociedade',payload=item->'payload',updated_at=now()
      where l.id=entry.id and l.fazenda_id=farm;
  end loop;
  update public.sociedades_pecuarias s set status='encerrada',data_fim=end_date,updated_at=now() where s.id=society_id and s.fazenda_id=farm;
  answer:=jsonb_build_object('society_id',society_id,'replayed',false);
  insert into public.society_closure_receipts(fazenda_id,client_tx_id,actor_user_id,command,result) values(farm,tx,actor_user_id,command,answer);
  return answer;
end $$;
revoke all on function public.internal_society_closure_v1(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.internal_society_closure_v1(uuid,jsonb) to service_role;

create function public.guard_j14_withdrawal_batch_identity() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('j14-transaction:'||new.fazenda_id::text||':'||new.client_tx_id::text,0));
  if exists(select 1 from public.society_closure_receipts r where r.fazenda_id=new.fazenda_id and r.client_tx_id=new.client_tx_id) then
    raise exception 'WITHDRAWAL_BATCH_IDENTITY_CONFLICT' using errcode='23505'; end if;
  return new;
end $$;
revoke all on function public.guard_j14_withdrawal_batch_identity() from public,anon,authenticated;
create trigger guard_j14_withdrawal_batch_identity before insert on public.animal_withdrawal_batch_receipts
  for each row execute function public.guard_j14_withdrawal_batch_identity();

create function public.guard_j14_society_closure() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if old.status='ativa' and new.status='encerrada' and current_setting('role',true) is distinct from 'service_role'
     and exists(select 1 from public.sociedade_animais l where l.sociedade_id=old.id and l.fazenda_id=old.fazenda_id and l.status='ativo' and l.deleted_at is null) then
    raise exception 'SOCIETY_ATOMIC_COMMAND_REQUIRED' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_j14_society_closure() from public,anon,authenticated;
create trigger guard_j14_society_closure before update on public.sociedades_pecuarias
  for each row execute function public.guard_j14_society_closure();
