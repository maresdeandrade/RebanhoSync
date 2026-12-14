-- J12: preserve and validate optional stillborn facts at the existing RPC boundary.
create or replace function public.apply_reproduction_command_v1(p_command jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_variable
declare
  farm uuid := (p_command->>'fazenda_id')::uuid;
  event_id uuid := (p_command#>>'{event,id}')::uuid;
  mother uuid := (p_command#>>'{event,animal_id}')::uuid;
  kind text := p_command#>>'{detail,tipo}';
  outcome jsonb := p_command#>'{detail,payload,resultados_crias}';
  calves jsonb := p_command->'calves';
  calf jsonb;
  stillborn_detail jsonb;
  stillborn_details jsonb := p_command#>'{detail,payload,detalhes_natimortos}';
  ord integer;
  birth_date date := (p_command#>>'{event,occurred_at}')::timestamptz at time zone 'America/Sao_Paulo';
  result jsonb;
begin
  if public.animal_lot_movement_actor_uid_v1() is null or public.has_membership(farm) is not true then
    return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_FORBIDDEN');
  end if;
  -- Previously confirmed facts retain their exact replay contract.
  if exists(select 1 from public.reproduction_command_receipts r where r.fazenda_id=farm and r.event_id=event_id) then
    return public.apply_reproduction_command_v1_j11(p_command);
  end if;
  if kind = 'parto' and stillborn_details is not null then
    if jsonb_typeof(stillborn_details) is distinct from 'array' or jsonb_typeof(outcome) is distinct from 'array' then
      return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_BIRTH_INVALID');
    end if;
    for stillborn_detail in select value from jsonb_array_elements(stillborn_details) loop
      if jsonb_typeof(stillborn_detail) is distinct from 'object'
        or (stillborn_detail->>'ordem') !~ '^[1-9][0-9]{0,8}$'
        or stillborn_detail->>'ordem' is null
        or stillborn_detail->>'sexo' not in ('F','M') or stillborn_detail->>'sexo' is null then
        return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_BIRTH_INVALID');
      end if;
      ord := (stillborn_detail->>'ordem')::integer;
      if ord > jsonb_array_length(outcome) or outcome->>(ord-1) is distinct from 'natimorto'
        or (select count(*) from jsonb_array_elements(stillborn_details) d where d->>'ordem'=ord::text) <> 1 then
        return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_BIRTH_INVALID');
      end if;
    end loop;
  end if;
  if kind = 'parto' and p_command#>>'{event,corrige_evento_id}' is not null and not exists (
    select 1 from public.eventos e join public.eventos_reproducao d on d.evento_id=e.id and d.fazenda_id=e.fazenda_id
    where e.id=(p_command#>>'{event,corrige_evento_id}')::uuid and e.fazenda_id=farm and e.animal_id=mother
      and e.occurred_at=(p_command#>>'{event,occurred_at}')::timestamptz
      and e.payload->'occurrence_precision' is not distinct from p_command#>'{event,payload,occurrence_precision}'
      and e.payload->'occurrence_date' is not distinct from p_command#>'{event,payload,occurrence_date}'
      and d.macho_id is not distinct from (p_command#>>'{detail,macho_id}')::uuid
      and d.payload->'data_parto_real' is not distinct from p_command#>'{detail,payload,data_parto_real}'
      and d.payload->'numero_crias' is not distinct from p_command#>'{detail,payload,numero_crias}'
      and d.payload->'resultados_crias' is not distinct from p_command#>'{detail,payload,resultados_crias}'
      and d.payload->'detalhes_natimortos' is not distinct from p_command#>'{detail,payload,detalhes_natimortos}'
      and d.payload->'episode_evento_id' is not distinct from p_command#>'{detail,payload,episode_evento_id}'
  ) then return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_BIRTH_CORRECTION_INVALID'); end if;
  if kind = 'parto' and p_command#>>'{event,corrige_evento_id}' is null then
    if p_command#>>'{detail,macho_id}' is not null and not exists (
      select 1 from public.animais a where a.id=(p_command#>>'{detail,macho_id}')::uuid and a.fazenda_id=farm
        and a.sexo='M' and a.deleted_at is null and (a.data_nascimento is null or a.data_nascimento <= birth_date)
    ) then return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_BIRTH_SIRE_INVALID'); end if;
    if jsonb_typeof(outcome) is distinct from 'array' or jsonb_typeof(calves) is distinct from 'array' then
      return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_BIRTH_INVALID');
    end if;
    if jsonb_array_length(outcome) < 1
      or (p_command#>>'{detail,payload,numero_crias}') is distinct from jsonb_array_length(outcome)::text
      or p_command#>>'{detail,payload,data_parto_real}' is distinct from birth_date::text
      or exists(select 1 from jsonb_array_elements_text(outcome) o where o is null or o not in ('vivo','natimorto'))
      or jsonb_array_length(calves) <> (select count(*) from jsonb_array_elements_text(outcome) o where o='vivo') then
      return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_BIRTH_INVALID');
    end if;
    for calf in select value from jsonb_array_elements(calves) loop
      ord := (calf#>>'{payload,ordem_cria}')::integer;
      if calf->>'id' is null or calf->>'identificacao' is null or btrim(calf->>'identificacao') = ''
        or calf->>'fazenda_id' is distinct from farm::text or calf->>'mae_id' is distinct from mother::text
        or calf->>'client_tx_id' is distinct from p_command->>'client_tx_id'
        or calf->>'client_op_id' is null or calf->>'client_op_id' = p_command->>'client_op_id'
        or calf->>'client_id' is null or calf->>'client_recorded_at' is null
        or calf->>'sexo' not in ('F','M') or calf->>'sexo' is null or calf->>'status' is distinct from 'ativo'
        or calf->>'origem' is distinct from 'nascimento' or calf->>'data_nascimento' is distinct from birth_date::text
        or (calf->>'pai_id') is distinct from p_command#>>'{detail,macho_id}'
        or calf#>>'{payload,birth_event_id}' is distinct from event_id::text
        or calf#>>'{payload,generated_from}' is distinct from 'evento_parto'
        or ord is null or ord < 1 or ord > jsonb_array_length(outcome) or outcome->>(ord-1) is distinct from 'vivo'
        or (select count(*) from jsonb_array_elements(calves) c where c#>>'{payload,ordem_cria}' = ord::text) <> 1 then
        return jsonb_build_object('status','REJECTED','reason_code','REPRODUCTION_BIRTH_INVALID');
      end if;
    end loop;
  end if;
  result := public.apply_reproduction_command_v1_j11(p_command);
  if kind = 'parto' and p_command#>>'{event,corrige_evento_id}' is null and result->>'status' = 'APPLIED' and result->>'replayed' = 'false' then
    for calf in select value from jsonb_array_elements(calves) loop
      insert into public.animais(id,fazenda_id,identificacao,sexo,status,lote_id,data_nascimento,pai_id,mae_id,nome,especie,origem,raca,payload,client_id,client_op_id,client_tx_id,client_recorded_at)
      values ((calf->>'id')::uuid,farm,calf->>'identificacao',(calf->>'sexo')::public.sexo_enum,'ativo',
        (calf->>'lote_id')::uuid,birth_date,(calf->>'pai_id')::uuid,mother,calf->>'nome',calf->>'especie','nascimento',calf->>'raca',calf->'payload',
        calf->>'client_id',(calf->>'client_op_id')::uuid,(p_command->>'client_tx_id')::uuid,
        (calf->>'client_recorded_at')::timestamptz);
    end loop;
  end if;
  return result;
exception when unique_violation then
  return jsonb_build_object('status','CONFLICT','reason_code','REPRODUCTION_BIRTH_IDENTITY_CONFLICT');
end $$;
