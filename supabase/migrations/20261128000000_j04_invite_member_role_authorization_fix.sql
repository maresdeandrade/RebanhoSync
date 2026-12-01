-- Narrow J04 invite and membership RPC authorization to the approved farm-role matrix.
-- Corrective/forward-only: preserve function signatures, farm-row serialization, RLS and grants.

create or replace function public.admin_set_member_role(_fazenda_id uuid, _target_user_id uuid, _new_role public.farm_role_enum)
returns void language plpgsql security definer set search_path = public
as $$
declare v_target public.user_fazendas%rowtype;
begin
  perform 1 from public.fazendas where id = _fazenda_id for update;
  if not found or not public.role_in_fazenda(_fazenda_id, array['owner']::public.farm_role_enum[]) then raise exception 'Forbidden'; end if;
  select * into v_target from public.user_fazendas where fazenda_id = _fazenda_id and user_id = _target_user_id and deleted_at is null;
  if not found then raise exception 'Membro nao encontrado.'; end if;
  if _new_role is null then raise exception 'Papel obrigatorio.'; end if;
  if v_target.role = _new_role then return; end if;
  if v_target.role = 'owner' and (select count(*) from public.user_fazendas where fazenda_id = _fazenda_id and role = 'owner' and deleted_at is null) <= 1 then
    raise exception 'Nao e permitido rebaixar o ultimo proprietario.';
  end if;
  update public.user_fazendas set role = _new_role, updated_at = now()
  where fazenda_id = _fazenda_id and user_id = _target_user_id and deleted_at is null;
end;
$$;

create or replace function public.admin_remove_member(_fazenda_id uuid, _target_user_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare v_target public.user_fazendas%rowtype; v_owner boolean;
begin
  perform 1 from public.fazendas where id = _fazenda_id for update;
  if not found or not public.role_in_fazenda(_fazenda_id, array['owner','manager']::public.farm_role_enum[]) then raise exception 'Forbidden'; end if;
  v_owner := public.role_in_fazenda(_fazenda_id, array['owner']::public.farm_role_enum[]);
  select * into v_target from public.user_fazendas where fazenda_id = _fazenda_id and user_id = _target_user_id;
  if not found then raise exception 'Membro nao encontrado.'; end if;
  if not v_owner and v_target.role <> 'cowboy' then raise exception 'Manager may revoke only cowboys'; end if;
  if v_target.deleted_at is not null then return; end if;
  if v_target.role = 'owner' and (select count(*) from public.user_fazendas where fazenda_id = _fazenda_id and role = 'owner' and deleted_at is null) <= 1 then
    raise exception 'Nao e permitido remover o ultimo proprietario.';
  end if;
  update public.user_fazendas set deleted_at = now(), updated_at = now() where fazenda_id = _fazenda_id and user_id = _target_user_id;
end;
$$;

create or replace function public.create_invite(_fazenda_id uuid, _email text default null, _phone text default null, _role public.farm_role_enum default 'cowboy')
returns public.farm_invites language plpgsql security definer set search_path = public
as $$
declare v_invite public.farm_invites; v_owner boolean; v_email text := nullif(lower(btrim(_email)), ''); v_phone text := nullif(btrim(_phone), '');
begin
  perform 1 from public.fazendas where id = _fazenda_id for update;
  if not found or not public.role_in_fazenda(_fazenda_id, array['owner','manager']::public.farm_role_enum[]) then raise exception 'Forbidden'; end if;
  v_owner := public.role_in_fazenda(_fazenda_id, array['owner']::public.farm_role_enum[]);
  if _role is null then raise exception 'Papel obrigatorio.'; end if;
  if not v_owner and _role <> 'cowboy' then raise exception 'Manager may invite only cowboys'; end if;
  if v_email is null and v_phone is null then raise exception 'Informe email ou telefone.'; end if;
  if v_email is not null and (length(v_email) > 254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then raise exception 'Email invalido.'; end if;
  if v_phone is not null then
    if v_phone !~ '^[+0-9().[:space:]-]+$' then raise exception 'Telefone invalido.'; end if;
    v_phone := regexp_replace(v_phone, '[^0-9]', '', 'g');
    if length(v_phone) < 8 or length(v_phone) > 15 then raise exception 'Telefone invalido.'; end if;
  end if;
  insert into public.farm_invites(fazenda_id, invited_by, email, phone, role)
  values(_fazenda_id, auth.uid(), v_email, v_phone, _role) returning * into v_invite;
  return v_invite;
end;
$$;

create or replace function public.accept_invite(_token uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_invite public.farm_invites%rowtype;
  v_member public.user_fazendas%rowtype;
  v_user auth.users%rowtype;
  v_farm uuid;
begin
  if auth.uid() is null then raise exception 'Forbidden'; end if;
  select fazenda_id into v_farm from public.farm_invites where token = _token;
  if not found then raise exception 'Invite expired or invalid'; end if;
  perform 1 from public.fazendas where id = v_farm for update;
  select * into v_invite from public.farm_invites where token = _token for update;
  select * into v_user from auth.users where id = auth.uid();
  -- Auth identity only. Editable profile/user_metadata never proves identity.
  if v_invite.email is not null then
    if v_user.email_confirmed_at is null then raise exception 'Confirme o email no Supabase Auth.'; end if;
    if lower(btrim(v_user.email)) is distinct from lower(btrim(v_invite.email)) then raise exception 'Email does not match'; end if;
  else
    if v_user.phone_confirmed_at is null or nullif(v_user.phone, '') is null then raise exception 'Telefone deve estar verificado no Supabase Auth; telefone do perfil nao comprova identidade.'; end if;
    if regexp_replace(v_user.phone, '[^0-9]', '', 'g') is distinct from regexp_replace(v_invite.phone, '[^0-9]', '', 'g') then raise exception 'Phone does not match'; end if;
  end if;
  select * into v_member from public.user_fazendas where fazenda_id = v_farm and user_id = auth.uid();
  -- A successful replay is a no-op, never a replay of the old authorization.
  if v_invite.status = 'accepted' then
    if v_member.user_id is not null and v_member.deleted_at is null then return; end if;
    raise exception 'Convite ja utilizado. Solicite um novo convite.';
  end if;
  if v_invite.status <> 'pending' or v_invite.expires_at <= now() or v_invite.deleted_at is not null then raise exception 'Invite expired or invalid'; end if;
  if v_member.user_id is not null and v_member.deleted_at is null then raise exception 'Already a member'; end if;
  if v_member.deleted_at is not null and v_invite.created_at <= v_member.deleted_at then raise exception 'Acesso revogado. Solicite um novo convite.'; end if;
  -- The issuer must still be authorized for this pending invite after acquiring the farm lock.
  if not exists (
    select 1 from public.user_fazendas uf
    where uf.fazenda_id = v_farm and uf.user_id = v_invite.invited_by and uf.deleted_at is null
      and (uf.role = 'owner' or (v_invite.role = 'cowboy' and uf.role = 'manager'))
  ) then raise exception 'Invite issuer no longer authorized'; end if;
  if v_member.user_id is null then
    insert into public.user_fazendas(user_id, fazenda_id, role, accepted_at, invited_by)
    values(auth.uid(), v_farm, v_invite.role, now(), v_invite.invited_by);
  else
    update public.user_fazendas set role = v_invite.role, accepted_at = now(), invited_by = v_invite.invited_by, deleted_at = null, updated_at = now()
    where fazenda_id = v_farm and user_id = auth.uid();
  end if;
  update public.farm_invites set status = 'accepted', updated_at = now() where id = v_invite.id;
end;
$$;

create or replace function public.cancel_invite(_invite_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare v_farm uuid; v_invite public.farm_invites%rowtype; v_owner boolean;
begin
  select fazenda_id into v_farm from public.farm_invites where id = _invite_id;
  perform 1 from public.fazendas where id = v_farm for update;
  if not found or not public.role_in_fazenda(v_farm, array['owner','manager']::public.farm_role_enum[]) then raise exception 'Forbidden'; end if;
  v_owner := public.role_in_fazenda(v_farm, array['owner']::public.farm_role_enum[]);
  select * into v_invite from public.farm_invites where id = _invite_id for update;
  if not found then raise exception 'Convite nao encontrado.'; end if;
  if not v_owner and v_invite.role <> 'cowboy' then raise exception 'Manager may cancel only cowboy invites'; end if;
  if v_invite.status = 'cancelled' then return; end if;
  if v_invite.status <> 'pending' then raise exception 'Convite nao esta pendente.'; end if;
  update public.farm_invites set status = 'cancelled', deleted_at = now(), updated_at = now() where id = _invite_id;
end;
$$;
