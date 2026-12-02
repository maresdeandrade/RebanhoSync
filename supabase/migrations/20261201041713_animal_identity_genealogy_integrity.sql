-- Display values remain untouched. Comparison removes combining accents and ECMAScript
-- whitespace after NFD, and folds ASCII capitals, independent of server locale.
create function public.animal_identifier_key(value text)
returns text language sql immutable strict parallel safe set search_path = pg_catalog as $$
  select translate(regexp_replace(normalize(value, NFD),
    U&'[\0300-\036F\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]', '', 'g'),
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
$$;

-- Building the index fails safely on existing collisions; no animal is renumbered.
create unique index animais_fazenda_identificacao_normalizada_uq
  on public.animais (fazenda_id, public.animal_identifier_key(identificacao));
alter table public.animais add constraint animais_identificacao_key_nonempty
  check (public.animal_identifier_key(identificacao) <> '');

-- Check existing ancestry before enabling the guard. UNION prevents an existing
-- cycle from making the audit itself loop forever.
do $$
begin
  if exists (
    with recursive ancestry(fazenda_id, origin, ancestor) as (
      select fazenda_id, id, parent from public.animais
      cross join lateral unnest(array[pai_id, mae_id]) parent where parent is not null
      union
      select a.fazenda_id, a.origin, parent from ancestry a
      join public.animais p on p.id = a.ancestor and p.fazenda_id = a.fazenda_id
      cross join lateral unnest(array[p.pai_id, p.mae_id]) parent where parent is not null
    ) select 1 from ancestry where origin = ancestor
  ) then raise exception 'ANIMAL_GENEALOGY_EXISTING_CYCLE'; end if;
end $$;

create function public.guard_animal_genealogy_v1()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and new.pai_id is not distinct from old.pai_id
     and new.mae_id is not distinct from old.mae_id
     and new.fazenda_id is not distinct from old.fazenda_id then return new; end if;
  if new.pai_id is null and new.mae_id is null then return new; end if;
  -- A fresh statement snapshot after the per-farm lock is essential to observe
  -- concurrent ancestry changes. Reject stronger snapshot isolation explicitly.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception using errcode = '25001', message = 'ANIMAL_GENEALOGY_REQUIRES_READ_COMMITTED';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.fazenda_id::text || ':animal-genealogy', 0));
  if exists (
    with recursive ancestry(id) as (
      select parent from unnest(array[new.pai_id,new.mae_id]) parent where parent is not null
      union
      select parent from ancestry a join public.animais p
        on p.id = a.id and p.fazenda_id = new.fazenda_id
      cross join lateral unnest(array[p.pai_id,p.mae_id]) parent where parent is not null
    ) select 1 from ancestry where id = new.id
  ) then raise exception using errcode = '23514', message = 'ANIMAL_GENEALOGY_CYCLE'; end if;
  return new;
end $$;
revoke all on function public.guard_animal_genealogy_v1() from public, anon, authenticated;
create trigger animais_genealogy_guard before insert or update of pai_id, mae_id, fazenda_id
on public.animais for each row execute function public.guard_animal_genealogy_v1();
