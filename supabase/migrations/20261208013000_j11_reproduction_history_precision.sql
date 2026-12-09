-- Preserve historical facts with inconsistent precision for explicit review.
-- The original command remains the sole writer and retains replay semantics.
alter function public.apply_reproduction_command_v1(jsonb) rename to apply_reproduction_command_v1_core;
revoke all on function public.apply_reproduction_command_v1_core(jsonb) from public, anon, authenticated, service_role;

create function public.apply_reproduction_command_v1(p_command jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_farm uuid := (p_command->>'fazenda_id')::uuid;
  v_animal uuid := (p_command#>>'{event,animal_id}')::uuid;
  v_event uuid := (p_command#>>'{event,id}')::uuid;
begin
  if public.animal_lot_movement_actor_uid_v1() is null or public.has_membership(v_farm) is not true then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_FORBIDDEN');
  end if;

  -- A committed command remains replayable even if a later historical fact
  -- requires review. The core checks both identity and full command content.
  if exists(select 1 from public.reproduction_command_receipts r where r.fazenda_id=v_farm and r.event_id=v_event) then
    return public.apply_reproduction_command_v1_core(p_command);
  end if;

  -- Use the same animal lock as the core so the check and write serialize.
  perform pg_advisory_xact_lock(hashtextextended(v_farm::text || ':reproduction-animal:' || v_animal::text, 0));
  if exists (
    select 1 from public.eventos e
    where e.fazenda_id=v_farm and e.animal_id=v_animal and e.dominio='reproducao' and e.deleted_at is null and e.id<>v_event
      and ((e.payload->>'occurrence_precision' is not null and e.payload->>'occurrence_precision' <> 'day')
        or (e.payload->>'occurrence_precision' = 'day' and
          e.payload->>'occurrence_date' is distinct from to_char(e.occurred_at at time zone 'America/Sao_Paulo','YYYY-MM-DD')))
  ) then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_HISTORY_REQUIRES_VALIDATION');
  end if;
  return public.apply_reproduction_command_v1_core(p_command);
end $$;

grant create on schema public to rebanhosync_movement_executor;
alter function public.apply_reproduction_command_v1(jsonb) owner to rebanhosync_movement_executor;
revoke create on schema public from rebanhosync_movement_executor;
revoke all on function public.apply_reproduction_command_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apply_reproduction_command_v1(jsonb) to authenticated;
