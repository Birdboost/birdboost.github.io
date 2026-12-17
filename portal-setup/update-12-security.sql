-- =====================================================================
--  BIRDBOOST · update 12 · security hardening
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It is safe to run again. Run it after updates 1 to 11.
--
--  What it does (the full report is in the Birdboost project files):
--   1. Admins: logins are checked against the real Supabase account on every
--      request (deleted, banned, unconfirmed or logged-out sessions stop
--      working at once), admin sessions end after 12 hours, and two-step
--      login (an authenticator app) is enforced once an admin turns it on.
--   2. Two admin levels: "owner" and "admin". Only an owner, logged in with
--      two-step login, can add or remove admins or change security switches.
--      Nobody can change their own level, and the last owner can't be removed.
--   3. A security log of every admin change that nobody can edit or delete
--      from the website, not even an owner.
--   4. Stronger protection against access-code guessing, including attacks
--      spread over many networks.
--   5. Shop: prices always come from the database, never from the browser.
--      Code checks are rate limited. Early Birds codes are no longer shown
--      to someone who types another person's email.
--   6. Smaller fixes: uploads, notification addresses, campaign and task
--      rules, size limits, and safer defaults for anything added later.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Safer defaults: anything created later is closed to the public
--    until a file grants it on purpose.
-- ---------------------------------------------------------------------
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on functions from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke all on functions from public;

-- ---------------------------------------------------------------------
-- 1. Who is calling: the real visitor address.
--    Cloudflare's cf-connecting-ip can't be faked. In x-forwarded-for the
--    LAST address is the one Supabase added; the first can be typed by anyone.
-- ---------------------------------------------------------------------
create or replace function public._client_ip() returns text
language plpgsql stable as $$
declare h json; xff text[];
begin
  begin h := nullif(current_setting('request.headers', true), '')::json;
  exception when others then h := null; end;
  if h is null then return 'unknown'; end if;
  if coalesce(trim(h ->> 'cf-connecting-ip'), '') <> '' then return left(trim(h ->> 'cf-connecting-ip'), 64); end if;
  xff := string_to_array(coalesce(h ->> 'x-forwarded-for', ''), ',');
  if coalesce(array_length(xff, 1), 0) > 0 and trim(xff[array_length(xff, 1)]) <> '' then
    return left(trim(xff[array_length(xff, 1)]), 64);
  end if;
  return 'unknown';
end $$;

-- A general rate limiter for public actions (shop code checks, sign-ups...).
create table if not exists public.rate_hits (
  bucket  text not null,
  ip      text not null,
  at      timestamptz not null default now()
);
create index if not exists rate_hits_idx on public.rate_hits (bucket, ip, at);
alter table public.rate_hits enable row level security;
revoke all on public.rate_hits from anon, authenticated;

-- true = allowed (and counted). false = this address has hit the limit.
create or replace function public._rate_ok(p_bucket text, p_max int, p_window interval) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_ip text := public._client_ip();
begin
  if (select count(*) from public.rate_hits where bucket = p_bucket and ip = v_ip and at > now() - p_window) >= p_max then
    return false;
  end if;
  insert into public.rate_hits (bucket, ip) values (p_bucket, v_ip);
  if random() < 0.02 then delete from public.rate_hits where at < now() - interval '1 day'; end if;
  return true;
end $$;
revoke execute on function public._rate_ok(text, int, interval) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Admins: two levels, checked against the real account
-- ---------------------------------------------------------------------
alter table public.admins add column if not exists role text not null default 'admin';
alter table public.admins add column if not exists added_by text;
do $$ begin
  alter table public.admins add constraint admins_role_check check (role in ('owner','admin'));
exception when duplicate_object then null; end $$;
-- The first admin who has a real login (the one from the original setup)
-- becomes the owner, unless an owner already exists.
update public.admins set role = 'owner'
 where not exists (select 1 from public.admins where role = 'owner')
   and email = (select a.email from public.admins a
                 where exists (select 1 from auth.users u where lower(u.email) = lower(a.email)
                                 and u.email_confirmed_at is not null and u.deleted_at is null
                                 and (u.banned_until is null or u.banned_until < now()))
                 order by a.created_at, a.email limit 1);

-- Security switches only an owner can change. Not readable by ambassadors.
insert into public.private_config (key, value) values
  ('security', jsonb_build_object('admin_mfa_required', false, 'admin_session_hours', 12))
on conflict (key) do nothing;

create or replace function public._sec(p_key text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select value -> p_key from public.private_config where key = 'security'), 'null'::jsonb);
$$;
revoke execute on function public._sec(text) from public, anon, authenticated;

-- The logged-in user's account, only if it is real and usable right now.
create or replace function public._admin_row() returns public.admins
language plpgsql stable security definer set search_path = public, auth as $$
declare a public.admins; u jsonb; c jsonb := auth.jwt(); hrs numeric; sid uuid;
begin
  if auth.uid() is null or coalesce(c ->> 'role', '') <> 'authenticated' then return null; end if;
  select to_jsonb(x) into u from auth.users x where x.id = auth.uid();
  if u is null or coalesce(u ->> 'email', '') = '' or (u ->> 'email_confirmed_at') is null
     or (u ->> 'deleted_at') is not null or coalesce((u ->> 'is_anonymous')::boolean, false)
     or ((u ->> 'banned_until') is not null and (u ->> 'banned_until')::timestamptz > now()) then
    return null;
  end if;
  -- The email in the login token must still be the account's email.
  if lower(coalesce(c ->> 'email', '')) <> lower(u ->> 'email') then return null; end if;
  -- The session must still exist (logging out ends it at once)...
  sid := nullif(c ->> 'session_id', '')::uuid;
  if sid is null or not exists (select 1 from auth.sessions s where s.id = sid) then return null; end if;
  -- ...and be younger than the session limit (12 hours by default).
  hrs := coalesce(nullif(public._sec('admin_session_hours')::text, 'null')::numeric, 12);
  if exists (select 1 from auth.sessions s where s.id = sid
              and s.created_at < now() - make_interval(secs => hrs * 3600)) then
    return null;
  end if;
  select * into a from public.admins where lower(email) = lower(u ->> 'email');
  if not found then return null; end if;
  return a;
exception when others then
  return null;   -- anything odd: not an admin
end $$;
revoke execute on function public._admin_row() from public, anon, authenticated;

-- Two-step: does this account have a verified authenticator app, and did
-- this login use it?
create or replace function public._mfa_enrolled() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified');
$$;
revoke execute on function public._mfa_enrolled() from public, anon, authenticated;
create or replace function public._aal2() returns boolean
language sql stable as $$ select coalesce(auth.jwt() ->> 'aal', '') = 'aal2' $$;

create or replace function public.is_admin() returns boolean
language plpgsql stable security definer set search_path = public as $$
declare a public.admins := public._admin_row();
begin
  if a.email is null then return false; end if;
  -- Once someone has set up two-step login, every request must use it.
  -- If the owner switched on "required for all admins", nobody gets in without it.
  if (public._mfa_enrolled() or coalesce(public._sec('admin_mfa_required')::text, 'false') = 'true')
     and not public._aal2() then
    return false;
  end if;
  return true;
end $$;

-- An owner, logged in with two-step login. Needed for admin and security changes.
create or replace function public.is_owner() returns boolean
language plpgsql stable security definer set search_path = public as $$
declare a public.admins := public._admin_row();
begin
  return a.role = 'owner' and public.is_admin() and public._aal2();
end $$;

-- What the admin page needs to know about the person logging in.
create or replace function public.admin_whoami() returns jsonb
language plpgsql stable security definer set search_path = public, auth as $$
declare a public.admins := public._admin_row(); listed boolean;
begin
  if auth.uid() is null then return jsonb_build_object('admin', false, 'reason', 'not_logged_in'); end if;
  if a.email is null then
    select exists (select 1 from public.admins where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))) into listed;
    return jsonb_build_object('admin', false, 'reason', case when listed then 'session_ended' else 'not_admin' end);
  end if;
  return jsonb_build_object(
    'admin', public.is_admin(),
    'reason', case when public.is_admin() then null else 'mfa_required' end,
    'email', a.email, 'role', a.role,
    'mfa_enrolled', public._mfa_enrolled(), 'aal2', public._aal2(),
    'mfa_required_for_all', coalesce(public._sec('admin_mfa_required')::text, 'false') = 'true',
    'session_hours', public._sec('admin_session_hours'));
end $$;

-- Admins table: everyone on it can see the list; only an owner can change it.
drop policy if exists admin_all on public.admins;
drop policy if exists admins_read on public.admins;
drop policy if exists admins_owner_insert on public.admins;
drop policy if exists admins_owner_update on public.admins;
drop policy if exists admins_owner_delete on public.admins;
create policy admins_read on public.admins for select to authenticated using (public.is_admin());
create policy admins_owner_insert on public.admins for insert to authenticated with check (public.is_owner());
create policy admins_owner_update on public.admins for update to authenticated using (public.is_owner()) with check (public.is_owner());
create policy admins_owner_delete on public.admins for delete to authenticated using (public.is_owner());
revoke all on public.admins from anon;
grant select, insert, update, delete on public.admins to authenticated;

-- Rules the database enforces, whoever asks.
create or replace function public._admins_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare me public.admins := public._admin_row(); owners int;
begin
  if tg_op in ('INSERT', 'UPDATE') then
    new.email := lower(trim(new.email));
    if new.email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'bad_email'; end if;
    if tg_op = 'INSERT' then new.added_by := coalesce(me.email, new.added_by); end if;
  end if;
  -- Nobody changes their own level or removes themselves through the website.
  if auth.uid() is not null and me.email is not null then
    if tg_op = 'UPDATE' and lower(old.email) = lower(me.email) and new.role is distinct from old.role then
      raise exception 'cannot_change_own_role';
    end if;
    if tg_op = 'DELETE' and lower(old.email) = lower(me.email) then raise exception 'cannot_remove_self'; end if;
  end if;
  -- There must always be at least one owner.
  if tg_op = 'DELETE' and old.role = 'owner' or tg_op = 'UPDATE' and old.role = 'owner' and new.role <> 'owner' then
    select count(*) into owners from public.admins where role = 'owner' and email <> old.email;
    if owners = 0 then raise exception 'last_owner'; end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke execute on function public._admins_guard() from public, anon, authenticated;
drop trigger if exists admins_guard on public.admins;
create trigger admins_guard before insert or update or delete on public.admins
  for each row execute function public._admins_guard();

-- Owner: change security switches (needs two-step login).
create or replace function public.admin_security_set(p_mfa_required boolean, p_session_hours int default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare cur jsonb;
begin
  if not public.is_owner() then raise exception 'owner_with_two_step_required'; end if;
  if p_mfa_required and not public._mfa_enrolled() then raise exception 'set_up_two_step_first'; end if;
  select value into cur from public.private_config where key = 'security';
  cur := coalesce(cur, '{}'::jsonb) || jsonb_build_object('admin_mfa_required', coalesce(p_mfa_required, false));
  if p_session_hours is not null then
    cur := cur || jsonb_build_object('admin_session_hours', greatest(1, least(p_session_hours, 72)));
  end if;
  insert into public.private_config (key, value) values ('security', cur)
  on conflict (key) do update set value = excluded.value;
  return cur;
end $$;

-- Every "admins only" rule now asks the (stricter) question once per request.
do $$
declare r record;
begin
  for r in select tablename from pg_policies where schemaname = 'public' and policyname = 'admin_all' and tablename <> 'admins' loop
    execute format('drop policy admin_all on public.%I', r.tablename);
    if r.tablename in ('push_subscriptions', 'push_log') then
      execute format('create policy admin_all on public.%I for select to authenticated using ((select public.is_admin()))', r.tablename);
    else
      execute format('create policy admin_all on public.%I for all to authenticated
                      using ((select public.is_admin())) with check ((select public.is_admin()))', r.tablename);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 3. Security log (audit trail). Written only by the database itself.
-- ---------------------------------------------------------------------
create table if not exists public.audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor       text,             -- admin email, or 'system'
  action      text not null,    -- insert / update / delete / login / ...
  target      text,             -- table name
  target_id   text,
  label       text,             -- a short, human name for the row (no secrets)
  changed     text[],           -- which fields changed (values are not logged)
  ip          text
);
create index if not exists audit_log_at on public.audit_log (at desc);
alter table public.audit_log enable row level security;
drop policy if exists audit_read on public.audit_log;
create policy audit_read on public.audit_log for select to authenticated using (public.is_admin());
revoke all on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;
revoke all on sequence public.audit_log_id_seq from anon, authenticated;

-- Even the database owner's API roles can't rewrite history.
create or replace function public._audit_lock() returns trigger
language plpgsql as $$
begin
  raise exception 'security_log_is_read_only';
end $$;
drop trigger if exists audit_lock on public.audit_log;
create trigger audit_lock before update or delete on public.audit_log
  for each row execute function public._audit_lock();

create or replace function public._audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;
  ch text[]; who text;
begin
  -- Only changes made by a logged-in person (admins) are logged here.
  -- Ambassador and customer actions are recorded in their own tables.
  if auth.uid() is null then return null; end if;
  if tg_op = 'UPDATE' then
    select array_agg(k order by k) into ch from jsonb_object_keys(r) k
     where r -> k is distinct from o -> k and k not in ('updated_at', 'code_last_used');
    if ch is null then return null; end if;
  end if;
  who := coalesce(auth.jwt() ->> 'email', auth.uid()::text);
  insert into public.audit_log (actor, action, target, target_id, label, changed, ip)
  values (who, lower(tg_op), tg_table_name,
          coalesce(r ->> 'id', r ->> 'email', r ->> 'key',
                   nullif(concat_ws('/', r ->> 'task_id', r ->> 'event_id', r ->> 'campaign_id', r ->> 'ambassador_id'), '')),
          left(coalesce(r ->> 'full_name', r ->> 'title', r ->> 'name', r ->> 'ref', r ->> 'email', r ->> 'key', r ->> 'item'), 120),
          ch, public._client_ip());
  return null;
end $$;
revoke execute on function public._audit() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['admins','ambassadors','tasks','task_done','events','event_people','products','preorders',
                           'sales','settings','shop_orders','campaigns','campaign_people','submissions','applications',
                           'received','early_birds','commission_payouts','private_config','push_subscriptions']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists zz_audit on public.%I', t);
      execute format('create trigger zz_audit after insert or update or delete on public.%I
                      for each row execute function public._audit()', t);
    end if;
  end loop;
end $$;

-- Admin page: note a login, and read the log.
create or replace function public.admin_log_event(p_action text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then return; end if;
  if p_action not in ('login', 'logout', 'export', 'mfa_enrolled', 'mfa_removed') then return; end if;
  insert into public.audit_log (actor, action, target, ip)
  values (auth.jwt() ->> 'email', p_action, 'admin_page', public._client_ip());
end $$;

create or replace function public.admin_security_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return jsonb_build_object(
    'wrong_codes_24h', (select count(*) from public.code_failures where tried_at > now() - interval '1 day'),
    'wrong_codes_15m', (select count(*) from public.code_failures where tried_at > now() - interval '15 minutes'),
    'networks_15m', (select count(distinct ip) from public.code_failures where tried_at > now() - interval '15 minutes'),
    'lockdown', (select count(*) from public.code_failures where tried_at > now() - interval '15 minutes') >= 100,
    'log', coalesce((select jsonb_agg(to_jsonb(l) - 'ip' order by l.at desc)
                       from (select * from public.audit_log order by at desc limit 80) l), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- 4. Access codes: guessing protection
--    Per network: 10 wrong codes in 15 minutes, then wait.
--    Whole site: if more than 100 wrong codes arrive in 15 minutes (an
--    attack from many networks), any network that has typed a wrong code
--    is paused until it calms down. Ambassadors using their right code
--    are not affected.
-- ---------------------------------------------------------------------
create or replace function public._amb(p_code text) returns public.ambassadors
language plpgsql security definer set search_path = public as $$
declare r public.ambassadors; v_ip text := public._client_ip(); mine int; total int;
begin
  select count(*) into mine from public.code_failures where ip = v_ip and tried_at > now() - interval '15 minutes';
  if mine >= 10 then r.full_name := 'too_many_tries'; return r; end if;
  if mine > 0 then
    select count(*) into total from public.code_failures where tried_at > now() - interval '15 minutes';
    if total >= 100 then r.full_name := 'too_many_tries'; return r; end if;
  end if;
  if length(coalesce(p_code, '')) > 64 then
    insert into public.code_failures (ip) values (v_ip);
    r.full_name := 'invalid_code'; return r;
  end if;
  select * into r from public.ambassadors
   where upper(access_code) = public._clean_code(p_code) and public._clean_code(p_code) <> '';
  if not found then
    insert into public.code_failures (ip) values (v_ip);
    delete from public.code_failures where tried_at < now() - interval '1 day';
    r := null; r.full_name := 'invalid_code'; return r;
  end if;
  if not r.is_active then r.id := null; r.full_name := 'account_inactive'; return r; end if;
  if r.code_status <> 'active' then r.id := null; r.full_name := 'code_revoked'; return r; end if;
  if r.code_expires_at is not null and r.code_expires_at < now() then
    r.id := null; r.full_name := 'code_expired'; return r;
  end if;
  if r.code_last_used is null or r.code_last_used < now() - interval '1 minute' then
    update public.ambassadors set code_last_used = now() where id = r.id;
  end if;
  return r;
end $$;
revoke execute on function public._amb(text) from public, anon, authenticated;

-- Ambassadors only get the settings that are meant for them.
create or replace function public._amb_settings() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from public.settings
   where key in ('whatsapp_link','welcome_message','instagram','tiktok','shop_discount_percent','commission_per_piece',
                 'perks','community_hashtag','vapid_public_key','early_bird_percent','whatsapp_channel_link');
$$;
revoke execute on function public._amb_settings() from public, anon, authenticated;

create or replace function public.amb_home(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code);
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  return jsonb_build_object(
    'me', jsonb_build_object(
      'name', me.full_name, 'city', me.city, 'store_code', me.store_code,
      'code_expires_at', me.code_expires_at),
    'settings', public._amb_settings(),
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'title', t.title, 'details', t.details, 'link', t.link,
               'due_date', t.due_date, 'is_open', t.is_open,
               'done', d.task_id is not null, 'proof_link', d.proof_link)
             order by t.is_open desc, t.due_date nulls last, t.created_at desc)
        from public.tasks t
        left join public.task_done d on d.task_id = t.id and d.ambassador_id = me.id
       where t.is_open or d.task_id is not null), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'title', e.title, 'brief', e.brief, 'location', e.location,
               'starts_at', e.starts_at, 'ends_at', e.ends_at, 'spots', e.spots,
               'dress_code', e.dress_code, 'is_open', e.is_open,
               'my_status', p.status,
               'team_size', (select count(*) from public.event_people x
                              where x.event_id = e.id and x.status = 'assigned'))
             order by e.starts_at nulls last)
        from public.events e
        left join public.event_people p on p.event_id = e.id and p.ambassador_id = me.id
       where e.is_open or p.status is not null), '[]'::jsonb),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pr.id, 'name', pr.name, 'description', pr.description,
               'price', pr.price, 'currency', pr.currency, 'sizes', pr.sizes,
               'stage', pr.stage, 'front_image', pr.front_image, 'back_image', pr.back_image,
               'model_url', pr.model_url, 'release_note', pr.release_note)
             order by pr.sort_order, pr.created_at desc)
        from public.products pr where pr.is_visible), '[]'::jsonb),
    'preorders', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', o.id, 'product_id', o.product_id, 'product', pr.name, 'size', o.size,
               'quantity', o.quantity, 'status', o.status, 'created_at', o.created_at)
             order by o.created_at desc)
        from public.preorders o join public.products pr on pr.id = o.product_id
       where o.ambassador_id = me.id), '[]'::jsonb),
    'sales', jsonb_build_object(
      'count', (select coalesce(sum(quantity), 0) from public.sales where ambassador_id = me.id),
      'recent', coalesce((
        select jsonb_agg(jsonb_build_object('item', s.item, 'quantity', s.quantity,
                                            'sold_on', s.sold_on) order by s.sold_on desc)
          from (select * from public.sales where ambassador_id = me.id
                order by sold_on desc, created_at desc limit 10) s), '[]'::jsonb))
  );
end $$;

-- Proof links must be ordinary web links (no javascript: and the like).
create or replace function public.amb_task_done(p_code text, p_task uuid, p_done boolean,
                                                p_proof_link text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code); v_link text := nullif(trim(coalesce(p_proof_link, '')), '');
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  if v_link is not null and v_link !~* '^https?://[^\s<>"]+$' then return jsonb_build_object('error', 'bad_link'); end if;
  if p_done then
    if not exists (select 1 from public.tasks where id = p_task and is_open) then
      raise exception 'task_closed';
    end if;
    insert into public.task_done (task_id, ambassador_id, proof_link)
    values (p_task, me.id, left(v_link, 600))
    on conflict (task_id, ambassador_id)
    do update set proof_link = excluded.proof_link, done_at = now();
  else
    delete from public.task_done where task_id = p_task and ambassador_id = me.id;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- At most 10 open pre-order requests per ambassador.
create or replace function public.amb_preorder(p_code text, p_product uuid, p_size text,
                                               p_quantity int default 1, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code); new_id uuid;
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  if not exists (select 1 from public.products
                  where id = p_product and is_visible and stage = 'preorder') then
    raise exception 'not_preorderable';
  end if;
  if (select count(*) from public.preorders where ambassador_id = me.id and status = 'requested') >= 10 then
    return jsonb_build_object('error', 'too_many_preorders');
  end if;
  insert into public.preorders (product_id, ambassador_id, size, quantity, note)
  values (p_product, me.id, left(nullif(trim(p_size), ''), 10), greatest(1, least(coalesce(p_quantity, 1), 50)),
          left(nullif(trim(p_note), ''), 400))
  returning id into new_id;
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

-- Campaigns: an ambassador can only mark campaigns that are running or
-- that they were added to.
create or replace function public.amb_campaign_done(p_code text, p_campaign uuid, p_done boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code);
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  if not exists (select 1 from public.campaigns c where c.id = p_campaign
                   and (c.is_active or exists (select 1 from public.campaign_people cp
                                                where cp.campaign_id = c.id and cp.ambassador_id = me.id))) then
    return jsonb_build_object('error', 'not_found');
  end if;
  insert into public.campaign_people (campaign_id, ambassador_id, status) values (p_campaign, me.id, case when p_done then 'done' else 'assigned' end)
  on conflict (campaign_id, ambassador_id) do update set status = excluded.status, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

-- Progress: only on tasks that are open (or already theirs) and campaigns
-- that are running (or already theirs).
create or replace function public.amb_progress(p_code text, p_kind text, p_id uuid, p_action text,
                                               p_step int default null, p_checked boolean default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code); v_tbl text; v_col text; v_ok boolean;
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  if p_kind = 'task' then
    v_tbl := 'task_progress'; v_col := 'task_id';
    select exists (select 1 from public.tasks t where t.id = p_id and (t.is_open
             or exists (select 1 from public.task_done d where d.task_id = t.id and d.ambassador_id = me.id)
             or exists (select 1 from public.task_progress x where x.task_id = t.id and x.ambassador_id = me.id))) into v_ok;
  elsif p_kind = 'campaign' and to_regclass('public.campaign_progress') is not null then
    v_tbl := 'campaign_progress'; v_col := 'campaign_id';
    execute 'select exists (select 1 from public.campaigns c where c.id = $1 and (c.is_active
               or exists (select 1 from public.campaign_people cp where cp.campaign_id = c.id and cp.ambassador_id = $2)))'
      into v_ok using p_id, me.id;
  else
    return jsonb_build_object('error', 'bad_kind');
  end if;
  if not v_ok then return jsonb_build_object('error', 'not_found'); end if;
  if p_action not in ('open', 'start', 'unstart', 'step') then return jsonb_build_object('error', 'bad_action'); end if;
  if p_action = 'step' and (p_step is null or p_step < 0 or p_step > 100) then return jsonb_build_object('error', 'bad_step'); end if;

  execute format('insert into public.%I (%I, ambassador_id, opened_at) values ($1, $2, now())
                  on conflict (%I, ambassador_id) do nothing', v_tbl, v_col, v_col) using p_id, me.id;
  if p_action = 'start' then
    execute format('update public.%I set started_at = coalesce(started_at, now()), updated_at = now()
                    where %I = $1 and ambassador_id = $2', v_tbl, v_col) using p_id, me.id;
  elsif p_action = 'unstart' then
    execute format('update public.%I set started_at = null, steps_done = ''{}'', updated_at = now()
                    where %I = $1 and ambassador_id = $2', v_tbl, v_col) using p_id, me.id;
  elsif p_action = 'step' then
    execute format('update public.%I set
                      steps_done = case when $3 then (select array_agg(distinct x order by x) from unnest(array_append(steps_done, $4)) x)
                                        else array_remove(steps_done, $4) end,
                      started_at = case when $3 then coalesce(started_at, now()) else started_at end,
                      updated_at = now()
                    where %I = $1 and ambassador_id = $2', v_tbl, v_col) using p_id, me.id, coalesce(p_checked, true), p_step;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- 5. Uploads and links
-- ---------------------------------------------------------------------
-- Only files uploaded to Birdboost's own "community" folder count as media.
create or replace function public._media_url(u text) returns text
language sql immutable as $$
  select case when u ~ '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/community/incoming/[A-Za-z0-9._-]+$'
              and u !~ '\.\.' then left(u, 600) end
$$;
revoke execute on function public._media_url(text) from public, anon, authenticated;

create or replace function public.community_submit(p_name text, p_contact text, p_media_url text, p_link text,
  p_caption text, p_place text, p_product text, p_consent boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ip text := public._client_ip(); v_media text := public._media_url(p_media_url); v_link text := public._url(p_link);
begin
  if not coalesce(p_consent, false) then return jsonb_build_object('error', 'consent'); end if;
  if v_media is null and coalesce(p_media_url, '') <> '' then return jsonb_build_object('error', 'bad_media'); end if;
  if v_media is null and v_link is null then return jsonb_build_object('error', 'nothing_sent'); end if;
  if (select count(*) from public.submissions where ip = v_ip and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'too_many');
  end if;
  if (select count(*) from public.submissions where ambassador_id is null and created_at > now() - interval '1 hour') >= 200 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.submissions (name, contact, kind, media_url, link, caption, place, product_ref, consent, ip)
  values (public._txt(p_name, 60), public._txt(p_contact, 120),
          case when v_media ~* '\.(mp4|mov|webm)$' then 'video' when v_media is null then 'link' else 'photo' end,
          v_media, v_link, public._txt(p_caption, 400), public._txt(p_place, 80), public._txt(p_product, 80), true, v_ip);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.amb_submit(p_code text, p_media_url text, p_link text, p_caption text, p_hashtags text,
  p_product text, p_campaign uuid, p_event uuid, p_place text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code); v_media text := public._media_url(p_media_url); v_link text := public._url(p_link);
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  if v_media is null and coalesce(p_media_url, '') <> '' then return jsonb_build_object('error', 'bad_media'); end if;
  if v_media is null and v_link is null then return jsonb_build_object('error', 'nothing_sent'); end if;
  if (select count(*) from public.submissions where ambassador_id = me.id and created_at > now() - interval '1 hour') >= 30 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.submissions (ambassador_id, kind, media_url, link, caption, hashtags, product_ref, campaign_id, event_id, place, consent)
  values (me.id, case when v_media ~* '\.(mp4|mov|webm)$' then 'video' when v_media is null then 'link' else 'photo' end,
          v_media, v_link, public._txt(p_caption, 600), public._txt(p_hashtags, 200), public._txt(p_product, 80),
          (select id from public.campaigns where id = p_campaign), (select id from public.events where id = p_event),
          public._txt(p_place, 80), true);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.amb_profile_save(p_code text, p_bio text, p_style text, p_instagram text, p_tiktok text,
  p_photo_url text, p_show boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code); v_photo text := public._media_url(p_photo_url);
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  if v_photo is null and coalesce(p_photo_url, '') <> '' and p_photo_url is distinct from me.photo_url then
    return jsonb_build_object('error', 'bad_media');
  end if;
  update public.ambassadors set bio = public._txt(p_bio, 400), style = public._txt(p_style, 160),
    instagram = public._txt(p_instagram, 60), tiktok = public._txt(p_tiktok, 60),
    photo_url = case when p_photo_url = '' then null
                     when v_photo is not null then v_photo else photo_url end,
    show_publicly = coalesce(p_show, false)
   where id = me.id;
  return jsonb_build_object('ok', true);
end $$;

-- Ambassador applications: limit the size of what can be sent.
create or replace function public.public_apply(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ip text := public._client_ip();
begin
  if jsonb_typeof(p) <> 'object' or pg_column_size(p) > 20000 then return jsonb_build_object('error', 'too_big'); end if;
  if coalesce(trim(p->>'name'), '') = '' then return jsonb_build_object('error', 'missing_name'); end if;
  if (select count(*) from public.applications where ip = v_ip and created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  if (select count(*) from public.applications where created_at > now() - interval '1 hour') >= 300 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.applications (full_name, age, city, phone, email, handles, answers, source, ip)
  values (left(trim(p->>'name'), 120), public._txt(p->>'age', 20), public._txt(p->>'city', 80),
          public._txt(p->>'whatsapp', 40), public._txt(p->>'email', 160), public._txt(p->>'handles', 300),
          p - 'name' - 'age' - 'city' - 'whatsapp' - 'email' - 'handles', public._txt(p->>'source', 120), v_ip);
  return jsonb_build_object('ok', true);
end $$;

-- Notifications may only be delivered to the real phone push services.
create or replace function public._push_endpoint_ok(e text) returns boolean
language sql immutable as $$
  select coalesce(e, '') ~ '^https://(fcm\.googleapis\.com|android\.googleapis\.com|web\.push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)/[^\s]*$'
         and length(e) <= 1000
$$;
create or replace function public.amb_push_subscribe(p_code text, p_endpoint text, p_p256dh text, p_auth text, p_device text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.ambassadors;
begin
  a := public._amb(p_code);
  if a.id is null then return jsonb_build_object('error', a.full_name); end if;
  if not public._push_endpoint_ok(p_endpoint) or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{80,100}$'
     or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{16,32}$' then
    return jsonb_build_object('error', 'bad_subscription');
  end if;
  if (select count(*) from public.push_subscriptions where ambassador_id = a.id and endpoint <> p_endpoint) >= 10 then
    return jsonb_build_object('error', 'too_many_devices');
  end if;
  insert into public.push_subscriptions (endpoint, ambassador_id, p256dh, auth, device)
  values (p_endpoint, a.id, p_p256dh, p_auth, left(p_device, 120))
  on conflict (endpoint) do update set ambassador_id = excluded.ambassador_id, p256dh = excluded.p256dh,
    auth = excluded.auth, device = excluded.device;
  return jsonb_build_object('ok', true);
end $$;
-- Remove any saved address that isn't a real push service.
delete from public.push_subscriptions where not public._push_endpoint_ok(endpoint);

-- Storage: public uploads only as a random name in incoming/, only photo
-- and video types, and at most 300 uploads an hour for the whole site.
create or replace function public._community_upload_ok(p_name text) returns boolean
language plpgsql stable security definer set search_path = public, storage as $$
begin
  if coalesce(p_name, '') !~ '^incoming/[A-Za-z0-9-]{8,80}\.(jpg|jpeg|png|webp|heic|heif|mp4|mov|webm)$' then return false; end if;
  return (select count(*) from storage.objects o where o.bucket_id = 'community'
            and o.created_at > now() - interval '1 hour') < 300;
end $$;
grant execute on function public._community_upload_ok(text) to anon, authenticated;

drop policy if exists community_anyone_upload on storage.objects;
create policy community_anyone_upload on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'community' and public._community_upload_ok(name));

update storage.buckets set file_size_limit = 26214400,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','image/heic','image/heif','video/mp4','video/quicktime','video/webm']
 where id = 'community';
-- Merch files (admins only): photos and 3D models, up to 50 MB.
update storage.buckets set file_size_limit = 52428800,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','model/gltf-binary','application/octet-stream']
 where id = 'merch';

-- ---------------------------------------------------------------------
-- 6. The shop
-- ---------------------------------------------------------------------
-- The built-in pieces (assets/catalog.js) with their real prices. Orders
-- for them use these prices, whatever the browser sends.
create table if not exists public.shop_builtin (
  item      text primary key,
  name      text not null,
  color     text,
  price     numeric(10,2),
  currency  text not null default 'USD'
);
alter table public.shop_builtin enable row level security;
drop policy if exists admin_all on public.shop_builtin;
create policy admin_all on public.shop_builtin for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.shop_builtin from anon;
grant select, insert, update, delete on public.shop_builtin to authenticated;
insert into public.shop_builtin (item, name, color, price, currency) values
  ('righteous-green', 'Righteous Tee', 'Green', 15, 'USD'),
  ('righteous-nude',  'Righteous Tee', 'Nude',  15, 'USD'),
  ('righteous-grey',  'Righteous Tee', 'Grey',  15, 'USD')
on conflict (item) do nothing;
drop trigger if exists zz_audit on public.shop_builtin;
create trigger zz_audit after insert or update or delete on public.shop_builtin
  for each row execute function public._audit();

-- Checking a code: 60 tries per 10 minutes per network.
create or replace function public.shop_check_code(p_code text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare a public.ambassadors; e public.early_birds; pct numeric; c text := public._clean_code(p_code);
begin
  if c = '' or length(c) > 40 then return jsonb_build_object('ok', false); end if;
  if not public._rate_ok('check_code', 60, interval '10 minutes') then
    return jsonb_build_object('ok', false, 'error', 'too_many');
  end if;
  select * into a from public.ambassadors where store_code = c and is_active;
  if found then
    begin
      select nullif(trim(value), '')::numeric into pct from public.settings where key = 'shop_discount_percent';
    exception when others then pct := null; end;
    return jsonb_build_object('ok', true, 'name', split_part(a.full_name, ' ', 1), 'percent', pct);
  end if;
  select * into e from public.early_birds where welcome_code = c;
  if found then
    if e.welcome_used_at is not null then return jsonb_build_object('ok', false, 'used', true); end if;
    return jsonb_build_object('ok', true, 'early_bird', true, 'percent', public._eb_pct());
  end if;
  return jsonb_build_object('ok', false);
end $$;

create or replace function public.shop_order(
  p_name text, p_phone text, p_email text, p_city text, p_delivery text,
  p_note text, p_code text, p_items jsonb, p_address text default null, p_ad text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ip text := public._client_ip();
  it jsonb; p public.products; b public.shop_builtin; q int; lines jsonb := '[]'::jsonb;
  v_sub numeric := 0; v_priced boolean := true; v_cur text := null;
  a public.ambassadors; e public.early_birds; v_pct numeric; v_ref text; v_code text; v_wc text;
begin
  if coalesce(trim(p_name), '') = '' or coalesce(trim(p_phone), '') = '' then
    return jsonb_build_object('error', 'missing_details');
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 20 then
    return jsonb_build_object('error', 'bad_items');
  end if;
  if (select count(*) from public.shop_orders where ip = v_ip and created_at > now() - interval '1 hour') >= 15 then
    return jsonb_build_object('error', 'too_many_orders');
  end if;
  if (select count(*) from public.shop_orders where created_at > now() - interval '1 hour') >= 300 then
    return jsonb_build_object('error', 'too_many_orders');
  end if;

  for it in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) <> 'object' then return jsonb_build_object('error', 'bad_items'); end if;
    begin q := greatest(1, least(coalesce((it->>'qty')::int, 1), 10));
    exception when others then return jsonb_build_object('error', 'bad_items'); end;
    if coalesce(it->>'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select * into p from public.products where id = (it->>'product_id')::uuid and in_shop;
      if not found then return jsonb_build_object('error', 'not_in_shop'); end if;
      if p.price is null then v_priced := false; else v_sub := v_sub + p.price * q; end if;
      v_cur := coalesce(v_cur, p.currency);
      lines := lines || jsonb_build_object('product_id', p.id, 'name', p.name, 'color', p.color,
                                           'size', nullif(left(trim(it->>'size'), 10), ''), 'qty', q, 'price', p.price);
    else
      -- A built-in piece: the price comes from shop_builtin, never from the browser.
      select * into b from public.shop_builtin where item = left(trim(coalesce(it->>'item', '')), 60);
      if found then
        if b.price is null then v_priced := false; else v_sub := v_sub + b.price * q; end if;
        v_cur := coalesce(v_cur, b.currency);
        lines := lines || jsonb_build_object('item', b.item, 'name', b.name, 'color', b.color,
                                             'size', nullif(left(trim(it->>'size'), 10), ''), 'qty', q, 'price', b.price,
                                             'source', 'website');
      else
        -- Not a piece we know: keep the order, but with no price (Birdboost confirms it).
        if coalesce(trim(it->>'name'), '') = '' then return jsonb_build_object('error', 'bad_items'); end if;
        v_priced := false;
        lines := lines || jsonb_build_object('item', left(trim(it->>'item'), 60), 'name', left(trim(it->>'name'), 80),
                                             'color', nullif(left(trim(it->>'color'), 40), ''),
                                             'size', nullif(left(trim(it->>'size'), 10), ''), 'qty', q, 'price', null,
                                             'source', 'website', 'price_check', 'unknown piece: confirm the price');
      end if;
    end if;
  end loop;

  v_code := nullif(public._clean_code(p_code), '');
  if v_code is not null then
    select * into a from public.ambassadors where store_code = v_code and is_active;
    if found then
      begin
        select nullif(trim(value), '')::numeric into v_pct from public.settings where key = 'shop_discount_percent';
      exception when others then v_pct := null; end;
    else
      select * into e from public.early_birds where welcome_code = v_code for update;
      if found then
        if e.welcome_used_at is null then v_wc := v_code; v_pct := public._eb_pct(); end if;
        v_code := null;
        if e.ambassador_id is not null then
          select * into a from public.ambassadors where id = e.ambassador_id;
          if found then v_code := a.store_code; end if;
        end if;
      else
        v_code := null;   -- not a real code: don't save it on the order
      end if;
    end if;
  end if;
  if v_pct is not null and (v_pct < 0 or v_pct > 90) then v_pct := null; end if;

  loop
    v_ref := 'BB-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 5));
    exit when not exists (select 1 from public.shop_orders where ref = v_ref);
  end loop;

  insert into public.shop_orders (ref, name, phone, email, city, delivery, address, note, items, currency,
                                  subtotal, discount_pct, total, store_code, ambassador_id, ip, ad, welcome_code)
  values (v_ref, left(trim(p_name), 120), left(trim(p_phone), 40), nullif(left(trim(p_email), 160), ''),
          nullif(left(trim(p_city), 80), ''), nullif(left(trim(p_delivery), 40), ''), nullif(left(trim(p_address), 300), ''),
          nullif(left(trim(p_note), 600), ''),
          lines, coalesce(v_cur, 'USD'),
          case when v_priced then v_sub end, v_pct,
          case when v_priced then round(v_sub * (1 - coalesce(v_pct, 0) / 100), 2) end,
          v_code, a.id, v_ip, public._ad(p_ad), v_wc);

  if v_wc is not null then
    update public.early_birds set welcome_used_at = now(), welcome_order = v_ref where id = e.id;
  end if;

  return jsonb_build_object('ok', true, 'ref', v_ref,
    'subtotal', case when v_priced then v_sub end, 'discount_pct', v_pct,
    'total', case when v_priced then round(v_sub * (1 - coalesce(v_pct, 0) / 100), 2) end);
end $$;

-- Early Birds: someone typing an email that's already on the list gets the
-- same friendly answer, but never that person's welcome code.
create or replace function public.early_bird_join(
  p_email text, p_name text default null, p_code text default null, p_ad text default null, p_page text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ip text := public._client_ip();
  v_email text := lower(trim(coalesce(p_email, '')));
  a public.ambassadors; v_code text; v_wc text;
begin
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' or length(v_email) > 160 then
    return jsonb_build_object('error', 'bad_email');
  end if;
  if not public._rate_ok('early_bird_join', 30, interval '1 hour') then
    return jsonb_build_object('error', 'too_many');
  end if;
  if exists (select 1 from public.early_birds where email = v_email) then
    return jsonb_build_object('ok', true, 'again', true, 'percent', public._eb_pct());
  end if;
  if (select count(*) from public.early_birds where created_at > now() - interval '1 hour') >= 300 then
    return jsonb_build_object('error', 'too_many');
  end if;

  v_code := nullif(public._clean_code(p_code), '');
  if v_code is not null then
    select * into a from public.ambassadors where store_code = v_code and is_active;
    if not found then v_code := null; end if;
  end if;

  loop
    v_wc := 'EB' || upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 8));
    exit when not exists (select 1 from public.early_birds where welcome_code = v_wc)
          and not exists (select 1 from public.ambassadors where store_code = v_wc);
  end loop;

  insert into public.early_birds (email, first_name, store_code, ambassador_id, ad, page, welcome_code, ip)
  values (v_email, nullif(left(trim(p_name), 60), ''), v_code, a.id, public._ad(p_ad),
          nullif(left(trim(p_page), 60), ''), v_wc, v_ip)
  on conflict (email) do nothing;
  if not found then
    return jsonb_build_object('ok', true, 'again', true, 'percent', public._eb_pct());
  end if;

  return jsonb_build_object('ok', true, 'code', v_wc, 'percent', public._eb_pct(),
                            'name', case when a.id is not null then split_part(a.full_name, ' ', 1) end);
end $$;

-- Data rules the database enforces even for admins' own mistakes.
do $$ begin
  alter table public.sales add constraint sales_quantity_ok check (quantity between 1 and 10000) not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.sales add constraint sales_amount_ok check (amount is null or amount >= 0) not valid;
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- 7. Who may call which function (again, to be sure)
-- ---------------------------------------------------------------------
revoke execute on function public._eb_pct(), public._progress_on_done(), public._push_poke(),
  public._sale_commission(), public._sales_link_ambassador(), public._audit(), public._audit_lock(),
  public._push_endpoint_ok(text), public._aal2()
  from public, anon, authenticated;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;
revoke execute on function public.is_owner(), public.admin_whoami(), public.admin_security_set(boolean, int),
  public.admin_log_event(text), public.admin_security_overview() from public, anon;
grant execute on function public.is_owner(), public.admin_whoami(), public.admin_security_set(boolean, int),
  public.admin_log_event(text), public.admin_security_overview() to authenticated;
revoke execute on function public.shop_check_code(text), public.early_bird_join(text,text,text,text,text),
  public.shop_order(text,text,text,text,text,text,text,jsonb,text,text), public.public_apply(jsonb),
  public.community_submit(text,text,text,text,text,text,text,boolean), public.amb_home(text),
  public.amb_task_done(text,uuid,boolean,text), public.amb_preorder(text,uuid,text,int,text),
  public.amb_campaign_done(text,uuid,boolean), public.amb_progress(text,text,uuid,text,int,boolean),
  public.amb_submit(text,text,text,text,text,text,uuid,uuid,text),
  public.amb_profile_save(text,text,text,text,text,text,boolean),
  public.amb_push_subscribe(text,text,text,text,text) from public;
grant execute on function public.shop_check_code(text), public.early_bird_join(text,text,text,text,text),
  public.shop_order(text,text,text,text,text,text,text,jsonb,text,text), public.public_apply(jsonb),
  public.community_submit(text,text,text,text,text,text,text,boolean), public.amb_home(text),
  public.amb_task_done(text,uuid,boolean,text), public.amb_preorder(text,uuid,text,int,text),
  public.amb_campaign_done(text,uuid,boolean), public.amb_progress(text,text,uuid,text,int,boolean),
  public.amb_submit(text,text,text,text,text,text,uuid,uuid,text),
  public.amb_profile_save(text,text,text,text,text,text,boolean),
  public.amb_push_subscribe(text,text,text,text,text) to anon, authenticated;

notify pgrst, 'reload schema';

select 'Security update 12 is in' as result,
  (select string_agg(email || ' (' || role || ')', ', ' order by role desc, email) from public.admins) as admins;
