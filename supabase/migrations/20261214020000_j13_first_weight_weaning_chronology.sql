-- An initial weighing can be entered after a confirmed weaning is pulled,
-- but its factual occurrence must precede the weaning.
do $$
declare
  definition text := replace(pg_get_functiondef('public.apply_calf_initial_weight_v1(jsonb)'::regprocedure), chr(13), '');
  previous text := $old$if not first_weight and exists(select 1 from public.eventos e where e.fazenda_id=farm and e.animal_id=animal_id and e.deleted_at is null and
    e.dominio='nutricao'$old$;
  revised text := $new$if exists(select 1 from public.eventos e where e.fazenda_id=farm and e.animal_id=animal_id and e.deleted_at is null and
    e.dominio='nutricao'$new$;
  same_day text := $old$(payload->>'milestone_key'='pesagem_d90' or (e.payload->>'occurrence_precision' is distinct from 'day'$old$;
  revised_day text := $new$(first_weight or payload->>'milestone_key'='pesagem_d90' or (e.payload->>'occurrence_precision' is distinct from 'day'$new$;
begin
  if strpos(definition, previous) = 0 or strpos(definition, same_day) = 0 then
    raise exception 'J13_INITIAL_WEIGHT_BASELINE_MISMATCH';
  end if;
  execute replace(replace(definition, previous, revised), same_day, revised_day);
end $$;
