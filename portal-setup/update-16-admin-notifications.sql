-- =====================================================================
--  BIRDBOOST · update 16 · Lock-screen notifications for admins
--
--  Admins who switch them on in the admin page get a notification on
--  their phone when:
--   * a new shop order comes in
--   * there's a new message in a chat group they belong to, or a private
--     message to them (who wrote, never what they said)
--  Nobody gets the same notification twice. Someone removed as an admin
--  stops getting them straight away.
--
--  Safe to run again. Needs updates 1 to 15. The "notify" function in
--  Supabase stays as it is.
-- =====================================================================

-- ---------- Tables (nobody can read these from the internet) ----------
-- One row per admin phone or computer that has notifications switched on.
create table if not exists public.admin_push_subs (
  endpoint    text primary key,
  email       text not null references public.admins(email) on update cascade on delete cascade,
  p256dh      text not null,
  auth        text not null,
  device      text,
  created_at  timestamptz not null default now()
);
create index if not exists admin_push_subs_email on public.admin_push_subs (email);

-- What each admin has already been told, so nothing is sent twice.
create table if not exists public.admin_push_log (
  email    text not null references public.admins(email) on update cascade on delete cascade,
  key      text not null,
  sent_at  timestamptz not null default now(),
  primary key (email, key)
);
alter table public.admin_push_subs enable row level security;
alter table public.admin_push_log  enable row level security;
revoke all on public.admin_push_subs, public.admin_push_log from public, anon, authenticated;

drop trigger if exists zz_audit on public.admin_push_subs;
create trigger zz_audit after insert or delete on public.admin_push_subs for each row execute function public._audit();

-- ---------- Admins: switch this phone on or off ----------
create or replace function public.admin_push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_device text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.admins;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  me := public._admin_row();
  if not public._push_endpoint_ok(p_endpoint) or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{80,100}$'
     or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{16,32}$' then raise exception 'bad_subscription'; end if;
  if (select count(*) from public.admin_push_subs where email = me.email and endpoint <> p_endpoint) >= 10 then
    raise exception 'too_many_devices';
  end if;
  insert into public.admin_push_subs as s (endpoint, email, p256dh, auth, device)
  values (p_endpoint, me.email, p_p256dh, p_auth, left(p_device, 40))
  on conflict (endpoint) do update set email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device,
    created_at = case when s.email = excluded.email then s.created_at else now() end;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_push_unsubscribe(p_endpoint text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  delete from public.admin_push_subs where endpoint = p_endpoint and email = (public._admin_row()).email;
  return jsonb_build_object('ok', true);
end $$;

-- "Send a test": to an ambassador, or (with no ambassador) to your own phones.
create or replace function public.admin_push_test(p_ambassador uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_ambassador is null then
    return coalesce((select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth,
        'title', 'Test from Birdboost', 'body', 'Admin notifications are working on this phone.', 'url', '/portal/admin/#overview', 'tag', 'bb-test'))
      from public.admin_push_subs s where s.email = (public._admin_row()).email), '[]'::jsonb);
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth,
      'title', 'Test from Birdboost', 'body', 'Notifications are working on this phone.', 'url', '/portal/#home', 'tag', 'bb-test'))
    from public.push_subscriptions s where s.ambassador_id = p_ambassador), '[]'::jsonb);
end $$;

-- New signing keys switch off every phone, so admin phones are cleared too.
create or replace function public.admin_push_setup(p_public text, p_private jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_public !~ '^[A-Za-z0-9_-]{86,88}$' or p_private->>'d' is null or p_private->>'kty' <> 'EC' then
    raise exception 'bad_keys';
  end if;
  delete from public.push_subscriptions where true;   -- "where true": Supabase refuses a delete without a where
  delete from public.admin_push_subs where true;
  insert into public.private_config (key, value) values ('vapid', jsonb_build_object('public', p_public, 'private', p_private))
  on conflict (key) do update set value = excluded.value;
  insert into public.settings (key, value) values ('vapid_public_key', p_public)
  on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- For the notify function ----------
create or replace function public.push_gone(p_endpoints text[])
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = any(p_endpoints);
  delete from public.admin_push_subs where endpoint = any(p_endpoints);
$$;

-- Chats with something an admin hasn't read or been told about yet. Skips
-- anyone looking at the admin page right now (seen in the last 45 seconds).
create or replace function public._admin_chat_due()
returns table (conv_id uuid, user_id uuid, email text, kind text, name text, last_seq bigint, sender text)
language sql stable security definer set search_path = public as $$
  select * from (
    select m.conv_id, m.user_id, ad.email, v.kind, v.name, v.last_seq,
           (select s.name from public.chat_messages x join public.chat_users s on s.id = x.sender
             where x.conv_id = m.conv_id and x.kind = 'msg' and x.sender <> m.user_id and x.seq > greatest(m.read_seq, m.notified_seq)
               and x.deleted_at is null and x.epoch >= m.from_epoch
             order by x.seq desc limit 1) sender
      from public.chat_members m
      join public.chat_convs v on v.id = m.conv_id
      join public.chat_users u on u.id = m.user_id and u.kind = 'admin' and not u.is_gone
      join public.admins ad on lower(ad.email) = lower(u.admin_email)
     where m.left_at is null and v.last_seq > greatest(m.read_seq, m.notified_seq)
       and (m.muted_until is null or m.muted_until < now())
       and coalesce(u.last_seen, 'epoch') < now() - interval '45 seconds' and public._chat_on('enabled')
       and exists (select 1 from public.admin_push_subs p where p.email = ad.email)) d
  where d.sender is not null
$$;

create or replace function public._admin_push() returns jsonb language plpgsql security definer set search_path = public as $$
declare orders jsonb := '[]'; chats jsonb := '[]';
begin
  -- New shop orders, from the moment the admin switched notifications on.
  begin
    with who as (select email, min(created_at) - interval '1 minute' since from public.admin_push_subs group by email),
    fresh as (
      insert into public.admin_push_log (email, key)
      select w.email, 'order:' || o.id from who w join public.shop_orders o
        on o.status = 'new' and o.created_at >= w.since and o.created_at > now() - interval '3 days'
      on conflict do nothing returning email, key)
    select coalesce(jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'p256dh', p.p256dh, 'auth', p.auth,
        'title', 'New shop order ' || o.ref,
        'body', left(split_part(o.name, ' ', 1), 30) || ' · ' || n.q || case when n.q = 1 then ' piece' else ' pieces' end || ' · '
          || case when o.total is null then 'price to confirm'
                  when coalesce(o.currency, 'USD') = 'USD' then '$' || to_char(o.total, 'FM999999990.00')
                  else o.currency || ' ' || to_char(o.total, 'FM999999990.00') end || '. Tap to open it.',
        'url', '/portal/admin/#orders', 'tag', 'order-' || o.id, 'image', null)), '[]') into orders
      from fresh f join public.shop_orders o on 'order:' || o.id = f.key
      cross join lateral (select coalesce(sum((i->>'qty')::int), 0) q from jsonb_array_elements(o.items) i) n
      join public.admin_push_subs p on p.email = f.email;
    delete from public.admin_push_log where sent_at < now() - interval '60 days';
  exception when others then orders := '[]'; raise warning 'admin order notifications: %', sqlerrm;
  end;

  -- New chat messages.
  begin
    with due as materialized (select * from public._admin_chat_due()),
    mark as (update public.chat_members m set notified_seq = d.last_seq from due d
              where m.conv_id = d.conv_id and m.user_id = d.user_id and m.notified_seq < d.last_seq returning m.conv_id, m.user_id)
    select coalesce(jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'p256dh', p.p256dh, 'auth', p.auth,
        'title', case when d.kind = 'dm' then 'Message from ' || d.sender else d.name end,
        'body', case when d.kind = 'dm' then 'Open the chat to read it.' else 'New message from ' || d.sender end,
        'url', '/portal/admin/#chat', 'tag', 'chat-' || d.conv_id, 'image', null)), '[]') into chats
      from due d join mark k on k.conv_id = d.conv_id and k.user_id = d.user_id
      join public.admin_push_subs p on p.email = d.email;
  exception when others then chats := '[]'; raise warning 'admin chat notifications: %', sqlerrm;
  end;
  return orders || chats;
exception when others then return '[]';   -- must never stop the ambassadors' notifications
end $$;

create or replace function public.push_claim() returns jsonb language sql security definer set search_path = public as $$
  select coalesce(public._push_claim_core(), '[]'::jsonb) || public._chat_push() || public._admin_push() $$;

-- ---------- Wake the notify function ----------
create or replace function public._push_poke() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.push_subscriptions) or exists (select 1 from public.admin_push_subs) then
    perform net.http_post(url := 'https://adgnxdiocoidwyenhtor.supabase.co/functions/v1/notify',
                          body := '{"type":"sweep"}'::jsonb,
                          headers := '{"Content-Type":"application/json"}'::jsonb);
  end if;
  return null;
exception when others then
  return null;   -- a notification problem must never stop you saving
end $$;
drop trigger if exists push_poke on public.shop_orders;
create trigger push_poke after insert on public.shop_orders for each statement execute function public._push_poke();

-- Every minute: send only if an admin still has something waiting (for example
-- a reply that came just after they closed the chat). Usually does nothing.
create or replace function public._admin_push_tick() returns void language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public._admin_chat_due()) or exists (
    select 1 from (select email, min(created_at) - interval '1 minute' since from public.admin_push_subs group by email) w
      join public.shop_orders o on o.status = 'new' and o.created_at >= w.since and o.created_at > now() - interval '3 days'
     where not exists (select 1 from public.admin_push_log l where l.email = w.email and l.key = 'order:' || o.id)) then
    perform net.http_post(url := 'https://adgnxdiocoidwyenhtor.supabase.co/functions/v1/notify',
                          body := '{"type":"sweep"}'::jsonb,
                          headers := '{"Content-Type":"application/json"}'::jsonb);
  end if;
  -- Keep this job's own history short.
  if extract(minute from now()) = 7 then
    delete from cron.job_run_details where end_time < now() - interval '2 days'
      and jobid in (select jobid from cron.job where jobname = 'birdboost-notify-admins');
  end if;
end $$;
select cron.schedule('birdboost-notify-admins', '* * * * *', 'select public._admin_push_tick()');

-- ---------- Who may call what ----------
revoke all on function public._admin_push(), public._admin_chat_due(), public._admin_push_tick(), public._push_poke() from public, anon, authenticated;
revoke all on function public.push_claim(), public.push_gone(text[]) from public, anon, authenticated;
grant execute on function public.push_claim(), public.push_gone(text[]) to service_role;
revoke all on function public.admin_push_subscribe(text, text, text, text), public.admin_push_unsubscribe(text),
  public.admin_push_test(uuid), public.admin_push_setup(text, jsonb) from public, anon;
grant execute on function public.admin_push_subscribe(text, text, text, text), public.admin_push_unsubscribe(text),
  public.admin_push_test(uuid), public.admin_push_setup(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
select 'Admin notifications are ready' as done;
