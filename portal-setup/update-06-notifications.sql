-- =====================================================================
--  BIRDBOOST  ·  update 6: lock-screen notifications for ambassadors
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It's safe to run again. Run updates 1 to 5 first if you haven't.
--
--  Ambassadors who switch notifications on in their portal get a
--  notification on their phone (even when it's locked) when:
--   * a new task is posted, and the day before it's due (or on the day)
--   * a new event is added, they're invited or put on the team, and the
--     day before an event they're going to
--   * a new piece is added to the preview store
--   * they're added to a campaign
--  Reminders only go out between 07:00 and 21:00 Zimbabwe time.
--  Nobody gets the same notification twice. Admins never get them.
--
--  This needs the "notify" Edge Function too (see SETUP.md).
-- =====================================================================

-- The two built-in Supabase helpers this uses: one makes web requests
-- from the database, the other runs a job every 5 minutes.
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
-- One row per phone or computer that has notifications switched on.
create table if not exists public.push_subscriptions (
  endpoint       text primary key,
  ambassador_id  uuid not null references public.ambassadors(id) on delete cascade,
  p256dh         text not null,
  auth           text not null,
  device         text,
  created_at     timestamptz not null default now()
);
create index if not exists push_subscriptions_amb on public.push_subscriptions (ambassador_id);

-- What each ambassador has already been told, so nothing is sent twice.
create table if not exists public.push_log (
  ambassador_id  uuid not null references public.ambassadors(id) on delete cascade,
  key            text not null,
  sent_at        timestamptz not null default now(),
  primary key (ambassador_id, key)
);

-- Private settings only the server can read (the notification signing key).
create table if not exists public.private_config (
  key    text primary key,
  value  jsonb
);

alter table public.push_subscriptions enable row level security;
alter table public.push_log           enable row level security;
alter table public.private_config     enable row level security;
-- Admins can see who has notifications on. Nobody else can read these
-- tables directly, and nobody at all can read private_config.
drop policy if exists admin_all on public.push_subscriptions;
create policy admin_all on public.push_subscriptions for select to authenticated using (public.is_admin());
drop policy if exists admin_all on public.push_log;
create policy admin_all on public.push_log for select to authenticated using (public.is_admin());
revoke all on public.private_config from anon, authenticated;
revoke all on public.push_subscriptions, public.push_log from anon;
grant select on public.push_subscriptions, public.push_log to authenticated;

-- ---------------------------------------------------------------------
-- Ambassadors: switch notifications on or off for this device
-- ---------------------------------------------------------------------
create or replace function public.amb_push_subscribe(p_code text, p_endpoint text, p_p256dh text, p_auth text, p_device text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.ambassadors;
begin
  a := public._amb(p_code);
  if a.id is null then return jsonb_build_object('error', a.full_name); end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{80,100}$'
     or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{16,32}$' then
    return jsonb_build_object('error', 'bad_subscription');
  end if;
  insert into public.push_subscriptions (endpoint, ambassador_id, p256dh, auth, device)
  values (p_endpoint, a.id, p_p256dh, p_auth, left(p_device, 120))
  on conflict (endpoint) do update set ambassador_id = excluded.ambassador_id, p256dh = excluded.p256dh,
    auth = excluded.auth, device = excluded.device;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.amb_push_unsubscribe(p_code text, p_endpoint text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.ambassadors;
begin
  a := public._amb(p_code);
  if a.id is null then return jsonb_build_object('error', a.full_name); end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and ambassador_id = a.id;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- Admins: one-time setup, status and test
-- ---------------------------------------------------------------------
-- Saves the signing keys made in the admin page. The public half goes in
-- settings (phones need it); the private half goes where only the server
-- can read it. New keys switch off every device that was signed up with
-- the old ones, so ambassadors would need to switch notifications on again.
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

create or replace function public.admin_push_status()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return jsonb_build_object(
    'ready',       exists (select 1 from public.private_config where key = 'vapid'),
    'devices',     (select count(*) from public.push_subscriptions),
    'ambassadors', (select count(distinct ambassador_id) from public.push_subscriptions),
    'sent_7d',     (select count(*) from public.push_log where sent_at > now() - interval '7 days'),
    'last_sent',   (select max(sent_at) from public.push_log));
end $$;

-- Used by the notify function when an admin presses "Send a test".
create or replace function public.admin_push_test(p_ambassador uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth,
      'title', 'Test from Birdboost', 'body', 'Notifications are working on this phone.', 'url', '/portal/#home', 'tag', 'bb-test'))
    from public.push_subscriptions s where s.ambassador_id = p_ambassador), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- For the notify function only (it uses the server key)
-- ---------------------------------------------------------------------
create or replace function public.push_keys()
returns jsonb language sql security definer set search_path = public as $$
  select value from public.private_config where key = 'vapid';
$$;

create or replace function public.push_gone(p_endpoints text[])
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = any(p_endpoints);
$$;

create or replace function public._when(t timestamptz) returns text language sql immutable as $$
  select to_char(t at time zone 'Africa/Harare', 'FMDy FMDD FMMon, HH24:MI');
$$;

-- Works out who should be told what right now, records it as sent, and
-- hands the list to the notify function.
create or replace function public.push_claim()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  lt     timestamp := now() at time zone 'Africa/Harare';
  today  date := (now() at time zone 'Africa/Harare')::date;
  awake  boolean := extract(hour from (now() at time zone 'Africa/Harare')) between 7 and 20;
  out    jsonb;
begin
  create temp table if not exists _push_c (
    ambassador_id uuid, key text, title text, body text, url text, tag text, image text) on commit drop;
  truncate _push_c;

  -- Ambassadors who can be reached: account on, code working, notifications on.
  create temp table if not exists _push_a on commit drop as select null::uuid id, null::timestamptz since limit 0;
  truncate _push_a;
  insert into _push_a
  select a.id, min(s.created_at) - interval '1 minute'
  from public.ambassadors a join public.push_subscriptions s on s.ambassador_id = a.id
  where coalesce((to_jsonb(a)->>'is_active')::boolean, true)   -- works with or without update 2
    and a.code_status = 'active' and (a.code_expires_at is null or a.code_expires_at > now())
  group by a.id;

  -- New task
  insert into _push_c
  select a.id, 'task_new:' || t.id, 'New task from Birdboost',
         t.title || coalesce(' · due ' || to_char(t.due_date, 'FMDy FMDD FMMon'), ''), '/portal/#tasks', 'task-' || t.id, null
  from _push_a a join public.tasks t on t.is_open and t.created_at > now() - interval '3 days' and t.created_at >= a.since
  where not exists (select 1 from public.task_done d where d.task_id = t.id and d.ambassador_id = a.id);

  -- Task due tomorrow or today (once, and not right after "new task")
  if awake then
    insert into _push_c
    select a.id, 'task_due:' || t.id,
           case when t.due_date = today then 'Due today: ' else 'Due tomorrow: ' end || t.title,
           'Tap to open your tasks and mark it done.', '/portal/#tasks', 'task-' || t.id, null
    from _push_a a join public.tasks t on t.is_open and t.due_date between today and today + 1
    where not exists (select 1 from public.task_done d where d.task_id = t.id and d.ambassador_id = a.id);
  end if;

  -- New event (skipped for people already invited or on the team: they get that instead)
  insert into _push_c
  select a.id, 'event_new:' || e.id, 'New event: ' || e.title,
         concat_ws(' · ', public._when(e.starts_at), e.location) || '. Open the brief and apply.', '/portal/#events', 'event-' || e.id, null
  from _push_a a join public.events e on e.is_open and e.created_at > now() - interval '3 days' and e.created_at >= a.since
       and (e.starts_at is null or e.starts_at > now())
  where not exists (select 1 from public.event_people p where p.event_id = e.id and p.ambassador_id = a.id);

  -- Invited to an event, or put on the team
  insert into _push_c
  select a.id, 'event_' || p.status || ':' || e.id,
         case p.status when 'assigned' then 'You''re on the team: ' else 'You''re invited: ' end || e.title,
         concat_ws(' · ', public._when(e.starts_at), e.location) || case p.status when 'assigned' then '. Read the brief.' else '. Tap to reply.' end,
         '/portal/#events', 'event-' || e.id, null
  from _push_a a join public.event_people p on p.ambassador_id = a.id and p.status in ('assigned', 'suggested')
       and p.updated_at > now() - interval '3 days'
       join public.events e on e.id = p.event_id and (e.starts_at is null or e.starts_at > now());

  if awake then
    -- An event you're going to (or applied for) is tomorrow or today
    insert into _push_c
    select a.id, 'event_soon:' || e.id,
           case when (e.starts_at at time zone 'Africa/Harare')::date = today then 'Today: ' else 'Tomorrow: ' end || e.title,
           concat_ws(' · ', to_char(e.starts_at at time zone 'Africa/Harare', 'HH24:MI'), e.location,
                     case when e.dress_code is not null and e.dress_code <> '' then 'Wear: ' || e.dress_code end)
             || case p.status when 'applied' then '. You applied for this one.' else '' end,
           '/portal/#events', 'event-' || e.id, null
    from _push_a a join public.event_people p on p.ambassador_id = a.id and p.status in ('assigned', 'applied')
         join public.events e on e.id = p.event_id
    where (e.starts_at at time zone 'Africa/Harare')::date between today and today + 1 and e.starts_at > now();

    -- An open event is 3 days away and you haven't applied yet
    insert into _push_c
    select a.id, 'event_near:' || e.id, e.title || ' is coming up',
           public._when(e.starts_at) || '. There''s still time to apply.', '/portal/#events', 'event-' || e.id, null
    from _push_a a join public.events e on e.is_open and e.starts_at > now()
         and (e.starts_at at time zone 'Africa/Harare')::date between today + 1 and today + 3
    where not exists (select 1 from public.event_people p where p.event_id = e.id and p.ambassador_id = a.id);
  end if;

  -- New piece in the preview store. Waits 3 minutes after it's added, so
  -- the photos have time to upload and show in the notification.
  insert into _push_c
  select a.id, 'merch_new:' || pr.id, 'New merch: ' || pr.name,
         case when pr.stage = 'preorder' then 'Pre-orders are open. See it in 3D in the preview store.'
              else 'See it in 3D in the preview store before anyone else.' end,
         '/portal/#store', 'merch-' || pr.id, pr.front_image
  from _push_a a join public.products pr on pr.is_visible and pr.created_at > now() - interval '3 days'
       and pr.created_at >= a.since and pr.created_at < now() - interval '3 minutes';

  -- Added to a campaign (only once update 5 has been run)
  if to_regclass('public.campaign_people') is not null then
    insert into _push_c
    select a.id, 'campaign:' || c.id, 'New campaign: ' || c.title,
           coalesce(nullif(left(c.brief, 120), ''), 'Open the portal to see the brief.') || coalesce(' ' || c.hashtag, ''),
           '/portal/#home', 'campaign-' || c.id, c.cover_image
    from _push_a a join public.campaign_people p on p.ambassador_id = a.id and p.status = 'assigned'
         and p.updated_at > now() - interval '3 days'
         join public.campaigns c on c.id = p.campaign_id and c.is_active;
  end if;

  -- Drop anything already sent.
  delete from _push_c c using public.push_log l where l.ambassador_id = c.ambassador_id and l.key = c.key;

  -- A reminder waits if the same person was told about that task or event
  -- in the last 12 hours (or is being told now). It goes out later instead.
  delete from _push_c r
  where split_part(r.key, ':', 1) in ('task_due', 'event_soon', 'event_near')
    and (exists (select 1 from _push_c n where n.ambassador_id = r.ambassador_id and n.tag = r.tag
                   and split_part(n.key, ':', 1) in ('task_new', 'event_new', 'event_assigned', 'event_suggested'))
      or exists (select 1 from public.push_log l where l.ambassador_id = r.ambassador_id and l.sent_at > now() - interval '12 hours'
                   and l.key in ('task_new:' || split_part(r.key, ':', 2), 'event_new:' || split_part(r.key, ':', 2),
                                 'event_assigned:' || split_part(r.key, ':', 2), 'event_suggested:' || split_part(r.key, ':', 2))));

  -- Claim them (so a second run at the same moment can't send them again)
  with fresh as (
    insert into public.push_log (ambassador_id, key)
    select distinct ambassador_id, key from _push_c
    on conflict do nothing
    returning ambassador_id, key)
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth,
           'title', c.title, 'body', c.body, 'url', c.url, 'tag', c.tag, 'image', c.image)), '[]'::jsonb)
  into out
  from fresh f
  join lateral (select * from _push_c c where c.ambassador_id = f.ambassador_id and c.key = f.key limit 1) c on true
  join public.push_subscriptions s on s.ambassador_id = f.ambassador_id;

  -- Keep the log small: forget anything older than 60 days.
  delete from public.push_log where sent_at < now() - interval '60 days';
  return out;
end $$;

-- ---------------------------------------------------------------------
-- Who may run what
-- ---------------------------------------------------------------------
revoke execute on function public.push_keys(), public.push_gone(text[]), public.push_claim() from public, anon, authenticated;
grant  execute on function public.push_keys(), public.push_gone(text[]), public.push_claim() to service_role;
revoke execute on function public.admin_push_setup(text, jsonb), public.admin_push_status(), public.admin_push_test(uuid) from public, anon;
grant  execute on function public.admin_push_setup(text, jsonb), public.admin_push_status(), public.admin_push_test(uuid) to authenticated;
grant  execute on function public.amb_push_subscribe(text, text, text, text, text), public.amb_push_unsubscribe(text, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- Wake the notify function when something changes, and every 5 minutes
-- ---------------------------------------------------------------------
create or replace function public._push_poke() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.push_subscriptions) then
    perform net.http_post(url := 'https://adgnxdiocoidwyenhtor.supabase.co/functions/v1/notify',
                          body := '{"type":"sweep"}'::jsonb,
                          headers := '{"Content-Type":"application/json"}'::jsonb);
  end if;
  return null;
exception when others then
  return null;   -- a notification problem must never stop you saving
end $$;

drop trigger if exists push_poke on public.tasks;
create trigger push_poke after insert on public.tasks for each statement execute function public._push_poke();
drop trigger if exists push_poke on public.events;
create trigger push_poke after insert on public.events for each statement execute function public._push_poke();
drop trigger if exists push_poke on public.event_people;
create trigger push_poke after insert or update on public.event_people for each statement execute function public._push_poke();
do $$ begin
  if to_regclass('public.campaign_people') is not null then
    drop trigger if exists push_poke on public.campaign_people;
    create trigger push_poke after insert or update on public.campaign_people for each statement execute function public._push_poke();
  end if;
end $$;

select cron.schedule('birdboost-notify', '*/5 * * * *', $job$
  select net.http_post(url := 'https://adgnxdiocoidwyenhtor.supabase.co/functions/v1/notify',
                       body := '{"type":"sweep"}'::jsonb,
                       headers := '{"Content-Type":"application/json"}'::jsonb)
  where exists (select 1 from public.push_subscriptions);
$job$);
