-- =====================================================================
--  BIRDBOOST  ·  update 11: roles for ambassadors
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It's safe to run again.
--
--  What it does:
--   * Each ambassador can have one or more roles, like Designer,
--     Photographer or Model. You set them in the admin page.
--   * The ambassador sees their roles in their own portal.
-- =====================================================================

alter table public.ambassadors add column if not exists roles text[] not null default '{}';

-- What the portal reads: the ambassador's own roles.
create or replace function public.amb_roles(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code);
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  return jsonb_build_object('roles', coalesce(to_jsonb(me.roles), '[]'::jsonb));
end $$;

revoke execute on function public.amb_roles(text) from public;
grant execute on function public.amb_roles(text) to anon, authenticated;

notify pgrst, 'reload schema';

select 'Ambassador roles are ready' as result,
  (select count(*) from public.ambassadors) as ambassadors;
