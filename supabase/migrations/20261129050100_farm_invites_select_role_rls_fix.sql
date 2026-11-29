-- Restrict direct invite reads to the approved farm-role matrix.
-- Owners may read every invite in their farm; managers may read cowboy invites only.
drop policy if exists farm_invites_select_manager on public.farm_invites;

create policy farm_invites_select_manager
on public.farm_invites
for select
to authenticated
using (
  public.role_in_fazenda(fazenda_id, array['owner']::public.farm_role_enum[])
  or (
    role = 'cowboy'::public.farm_role_enum
    and public.role_in_fazenda(fazenda_id, array['manager']::public.farm_role_enum[])
  )
);
