-- =====================================================================
--  BIRDBOOST · update 17 · Broadcast a message to the ambassadors
--
--  Admins type a message in the admin page (Broadcast) and choose 1 to 7
--  days. It moves across the top of every ambassador's portal until the
--  time is up or an admin takes it down. One message shows at a time:
--  posting a new one replaces the old one.
--
--  Safe to run again. Needs updates 1 to 12.
-- =====================================================================

create table if not exists public.broadcasts (
  id          uuid primary key default gen_random_uuid(),
  message     text not null check (char_length(message) between 1 and 200),
  days        int  not null check (days between 1 and 7),
  whatsapp    boolean not null default false,   -- show a "Join WhatsApp" button (uses the link in Settings)
  created_at  timestamptz not null default now(),
  ends_at     timestamptz not null,
  stopped_at  timestamptz                       -- taken down early, or replaced by a newer one
);
create index if not exists broadcasts_newest on public.broadcasts (created_at desc);

-- Admins can read the list. Nobody writes to it directly: only the functions below do.
alter table public.broadcasts enable row level security;
revoke all on public.broadcasts from anon, authenticated;
grant select on public.broadcasts to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'broadcasts' and policyname = 'admin_read') then
    create policy admin_read on public.broadcasts for select to authenticated using ((select public.is_admin()));
  end if;
end $$;
create or replace trigger zz_audit after insert or update on public.broadcasts for each row execute function public._audit();

-- Post a message. The end time is worked out here, not on the admin's phone.
create or replace function public.admin_broadcast_post(p_message text, p_days int, p_whatsapp boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m text := btrim(regexp_replace(coalesce(p_message, ''), '\s+', ' ', 'g')); b public.broadcasts;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if char_length(m) not between 1 and 200 then raise exception 'broadcast_message'; end if;
  if p_days is null or p_days not between 1 and 7 then raise exception 'broadcast_days'; end if;
  perform pg_advisory_xact_lock(hashtext('birdboost_broadcast'));   -- two admins posting at once
  update public.broadcasts set stopped_at = now() where stopped_at is null and ends_at > now();
  insert into public.broadcasts (message, days, whatsapp, ends_at)
  values (m, p_days, coalesce(p_whatsapp, false), now() + make_interval(days => p_days)) returning * into b;
  return to_jsonb(b);
end $$;

-- Take the message down now.
create or replace function public.admin_broadcast_stop()
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  update public.broadcasts set stopped_at = now() where stopped_at is null and ends_at > now();
end $$;

-- What an ambassador sees: the message showing right now, or nothing.
create or replace function public.amb_broadcast(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code);
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  return jsonb_build_object('broadcast', (
    select jsonb_build_object('id', b.id, 'message', b.message, 'whatsapp', b.whatsapp, 'ends_at', b.ends_at)
      from public.broadcasts b where b.stopped_at is null and b.ends_at > now()
     order by b.created_at desc limit 1));
end $$;

revoke all on function public.admin_broadcast_post(text, int, boolean), public.admin_broadcast_stop() from public, anon;
grant execute on function public.admin_broadcast_post(text, int, boolean), public.admin_broadcast_stop() to authenticated;
revoke all on function public.amb_broadcast(text) from public;
grant execute on function public.amb_broadcast(text) to anon, authenticated;

notify pgrst, 'reload schema';
select 'Broadcast is ready' as done;
