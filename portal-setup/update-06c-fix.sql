-- BIRDBOOST · fix 2 for update 6: "column a.is_active does not exist"
-- Paste this into Supabase > SQL Editor > New query > Run. Safe to run again.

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

revoke execute on function public.push_claim() from public, anon, authenticated;
grant  execute on function public.push_claim() to service_role;
