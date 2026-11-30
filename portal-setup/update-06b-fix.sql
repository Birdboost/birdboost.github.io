-- BIRDBOOST · fix for update 6: the "Switch on notifications" button
-- Paste this into Supabase > SQL Editor > New query > Run. Safe to run again.

create or replace function public.admin_push_setup(p_public text, p_private jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_public !~ '^[A-Za-z0-9_-]{86,88}$' or p_private->>'d' is null or p_private->>'kty' <> 'EC' then
    raise exception 'bad_keys';
  end if;
  delete from public.push_subscriptions where true;   -- "where true": Supabase refuses a delete without a where
  insert into public.private_config (key, value) values ('vapid', jsonb_build_object('public', p_public, 'private', p_private))
  on conflict (key) do update set value = excluded.value;
  insert into public.settings (key, value) values ('vapid_public_key', p_public)
  on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true);
end $$;
