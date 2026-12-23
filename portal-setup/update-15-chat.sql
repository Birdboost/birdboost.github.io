-- =====================================================================
--  BIRDBOOST · update 15 · Secure ambassador chat
--
--  Private and group chat inside the Flock portal and the admin page.
--  Safe to run again. Needs updates 1 to 14.
--
--  How it is protected
--   * Messages, photos and documents are encrypted on the sender's phone and
--     decrypted on the reader's phone. This database only ever holds
--     scrambled text. Birdboost, Supabase and admins can't read it here.
--   * No table below can be reached from the internet. The website can only
--     call the chat_* functions, and each one checks who is asking, that
--     their session is alive, and that they belong to that conversation.
--   * An access code alone doesn't open the chat. It also needs the person's
--     own chat password, which never leaves their phone.
--   * Names of groups, who is in them, and when messages were sent are not
--     encrypted, because the database needs them to deliver messages.
-- =====================================================================

-- ---------- Tables ----------
create table if not exists public.chat_users (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('ambassador', 'admin')),
  ambassador_id uuid unique references public.ambassadors(id) on delete set null,
  admin_email   text unique,
  name          text not null,
  key_gen       int  not null default 0,          -- 0 = chat not set up yet
  pub_box       text, pub_sign text,              -- public keys (safe to share)
  salt          text,
  proof_hash    text,                             -- fingerprint of a value worked out from the chat password
  sealed        text,                             -- private keys, locked with the chat password on the phone
  rproof_hash   text, rsealed text,               -- the same, for the recovery code
  dm_mode       text check (dm_mode in ('all', 'admins', 'off')),   -- empty = automatic
  show_online   boolean not null default true,
  is_gone       boolean not null default false,
  last_seen     timestamptz,
  setup_at      timestamptz,
  created_at    timestamptz not null default now());

create table if not exists public.chat_user_keys (
  user_id uuid not null references public.chat_users(id) on delete cascade,
  gen int not null, pub_box text not null, pub_sign text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, gen));

create table if not exists public.chat_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.chat_users(id) on delete cascade,
  token_hash text not null unique,                -- only a fingerprint of the session token is kept
  topic text not null unique, device text, ip text,
  created_at timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz, revoked_why text);
create index if not exists chat_sessions_user on public.chat_sessions (user_id) where revoked_at is null;

create table if not exists public.chat_convs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('dm', 'group')),
  dm_key text unique,
  name text, about text, icon text, image text,
  who_send text not null default 'all'    check (who_send in ('all', 'mods', 'admins')),
  who_add  text not null default 'admins' check (who_add  in ('all', 'mods', 'admins')),
  who_edit text not null default 'admins' check (who_edit in ('all', 'mods', 'admins')),
  share_history boolean not null default true,    -- people added later can read earlier messages
  auto_join boolean not null default false,       -- new ambassadors are added by themselves
  archived_at timestamptz,
  epoch int not null default 0,                   -- which key is in use
  rekey boolean not null default true,            -- the next message needs a new key first
  last_seq bigint not null default 0,
  last_at timestamptz not null default now(),
  created_at timestamptz not null default now());

create table if not exists public.chat_members (
  conv_id uuid not null references public.chat_convs(id) on delete cascade,
  user_id uuid not null references public.chat_users(id) on delete cascade,
  role text not null default 'member' check (role in ('member', 'mod', 'admin')),
  silenced boolean not null default false,
  joined_at timestamptz not null default now(), left_at timestamptz,
  from_epoch int not null default 0,              -- can't read anything encrypted before this key
  read_seq bigint not null default 0, delivered_seq bigint not null default 0, notified_seq bigint not null default 0,
  muted_until timestamptz, typing_at timestamptz,
  primary key (conv_id, user_id));
create index if not exists chat_members_user on public.chat_members (user_id) where left_at is null;

create table if not exists public.chat_epochs (
  conv_id uuid not null references public.chat_convs(id) on delete cascade,
  epoch int not null, creator uuid not null references public.chat_users(id), creator_gen int not null,
  commit_hash text not null, sig text not null, created_at timestamptz not null default now(),
  primary key (conv_id, epoch));

create table if not exists public.chat_wraps (    -- each conversation key, locked separately for each member
  conv_id uuid not null, epoch int not null,
  user_id uuid not null references public.chat_users(id) on delete cascade,
  gen int not null, sealed text not null,
  primary key (conv_id, epoch, user_id),
  foreign key (conv_id, epoch) references public.chat_epochs (conv_id, epoch) on delete cascade);

create table if not exists public.chat_files (
  id uuid primary key default gen_random_uuid(),
  conv_id uuid not null references public.chat_convs(id) on delete cascade,
  uploader uuid not null references public.chat_users(id),
  size int not null, data bytea not null,         -- scrambled; the name, type and key are inside the message
  attached boolean not null default false,
  created_at timestamptz not null default now());
alter table public.chat_files alter column data set storage external;

create table if not exists public.chat_messages (
  conv_id uuid not null references public.chat_convs(id) on delete cascade,
  seq bigint not null,
  kind text not null default 'msg' check (kind in ('msg', 'event')),
  sender uuid references public.chat_users(id), sender_gen int,
  client_id uuid, epoch int not null default 0,
  nonce text, cipher text, sig text,              -- scrambled message
  meta jsonb,                                     -- only for events like "Alice was added"
  file_id uuid references public.chat_files(id) on delete set null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz, deleted_by uuid,
  primary key (conv_id, seq));
create unique index if not exists chat_messages_once on public.chat_messages (conv_id, sender, client_id);
create index if not exists chat_messages_sender on public.chat_messages (sender, created_at);
create index if not exists chat_messages_file on public.chat_messages (file_id) where file_id is not null;

create table if not exists public.chat_blocks (
  user_id uuid not null references public.chat_users(id) on delete cascade,
  blocked uuid not null references public.chat_users(id) on delete cascade,
  created_at timestamptz not null default now(), primary key (user_id, blocked));

create table if not exists public.chat_reports (
  id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(),
  reporter uuid references public.chat_users(id), reported uuid references public.chat_users(id),
  conv_id uuid references public.chat_convs(id) on delete set null,
  reason text not null, nonce text, cipher text, wraps jsonb,    -- what the reporter chose to share, locked for admins
  status text not null default 'open' check (status in ('open', 'closed')), closed_by text, closed_at timestamptz);

create table if not exists public.chat_alerts (   -- "new login" and similar, shown to the person
  id bigint generated always as identity primary key,
  user_id uuid not null references public.chat_users(id) on delete cascade,
  kind text not null, detail text, at timestamptz not null default now(), seen_at timestamptz, pushed_at timestamptz);

create table if not exists public.chat_log (      -- security log: never any message contents
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  kind text not null, alert boolean not null default false,
  user_id uuid, who text, target text, detail text, ip text);
create index if not exists chat_log_at on public.chat_log (at desc);
create index if not exists chat_log_user on public.chat_log (user_id, kind, at);

create table if not exists public.chat_rate (user_id uuid not null, bucket text not null, at timestamptz not null default now());
create index if not exists chat_rate_i on public.chat_rate (user_id, bucket, at);

-- Closed to everyone. Only the functions below can touch these tables.
do $$ declare t text; begin
  foreach t in array array['chat_users','chat_user_keys','chat_sessions','chat_convs','chat_members','chat_epochs','chat_wraps',
      'chat_files','chat_messages','chat_blocks','chat_reports','chat_alerts','chat_log','chat_rate'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

drop trigger if exists chat_log_lock on public.chat_log;
create trigger chat_log_lock before update or delete on public.chat_log for each row execute function public._audit_lock();
drop trigger if exists chat_log_lock_all on public.chat_log;
create trigger chat_log_lock_all before truncate on public.chat_log for each statement execute function public._audit_lock();

insert into public.private_config (key, value) values ('chat',
  '{"enabled": true, "dm_enabled": true, "files_enabled": true, "session_days": 30, "protect_minors": true}'::jsonb)
on conflict (key) do nothing;

do $$ begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'public' and t.typname = 'chat_ctx') then
    create type public.chat_ctx as (uid uuid, sid uuid, kind text, name text, gen int, topic text, err text);
  end if; end $$;

-- ---------- Small helpers ----------
create or replace function public._chat_cfg(p_key text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select value -> p_key from public.private_config where key = 'chat'), 'null'::jsonb) $$;
create or replace function public._chat_on(p_key text) returns boolean language sql stable security definer set search_path = public as $$
  select public._chat_cfg(p_key) = 'true'::jsonb $$;
create or replace function public._chat_hash(p text) returns text language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(p, 'UTF8')), 'hex') $$;
-- 256-bit random value from the system's secure random generator
create or replace function public._chat_secret() returns text language sql volatile set search_path = public as $$
  select encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'hex') $$;
-- Scrambled values must be plain base64url and a sensible size.
create or replace function public._chat_b64(p text, p_min int, p_max int) returns boolean language sql immutable set search_path = public as $$
  select p is not null and length(p) between p_min and p_max and p ~ '^[A-Za-z0-9_-]+$' $$;
create or replace function public._chat_netmask(p text) returns text language sql immutable set search_path = public as $$
  select case when p is null or p = 'unknown' then null
              when p like '%:%' then split_part(p, ':', 1) || ':' || split_part(p, ':', 2) || ':…'
              else split_part(p, '.', 1) || '.' || split_part(p, '.', 2) || '.x.x' end $$;

create or replace function public._chat_log(p_kind text, p_alert boolean, p_user uuid, p_who text, p_target text default null, p_detail text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  -- The same warning isn't written more than once a minute, so nobody can flood the log.
  if p_alert and exists (select 1 from public.chat_log where kind = p_kind and user_id is not distinct from p_user
        and target is not distinct from p_target and ip = public._client_ip() and at > now() - interval '1 minute') then return; end if;
  insert into public.chat_log (kind, alert, user_id, who, target, detail, ip)
  values (p_kind, p_alert, p_user, left(p_who, 120), left(p_target, 160), left(p_detail, 200), public._client_ip());
end $$;

create or replace function public._chat_rate(p_user uuid, p_bucket text, p_max int, p_window interval) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text || p_bucket, 15));   -- one at a time, so many requests at once can't slip past
  if (select count(*) from public.chat_rate where user_id = p_user and bucket = p_bucket and at > now() - p_window) >= p_max then
    perform public._chat_log('rate_limited', true, p_user, (select name from public.chat_users where id = p_user), p_bucket);
    return false;
  end if;
  insert into public.chat_rate (user_id, bucket) values (p_user, p_bucket);
  if random() < 0.02 then delete from public.chat_rate where at < now() - interval '1 day'; end if;
  return true;
end $$;

-- Tells the members' open phones "something changed, go and check". Never any content.
create or replace function public._chat_poke(p_users uuid[], p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare t text;
begin
  for t in select s.topic from public.chat_sessions s where s.user_id = any(p_users) and s.revoked_at is null
             and s.expires_at > now() and s.last_seen > now() - interval '15 minutes' loop
    perform realtime.send(p, 'poke', t, false);
  end loop;
exception when others then null;   -- live updates being down must never stop a message
end $$;
create or replace function public._chat_poke_conv(p_conv uuid, p jsonb, p_except uuid default null) returns void language sql security definer set search_path = public as $$
  select public._chat_poke((select array_agg(user_id) from public.chat_members where conv_id = p_conv and left_at is null and user_id is distinct from p_except), p) $$;

-- ---------- Who is asking? ----------
create or replace function public._chat_amb_problem(a public.ambassadors) returns text language sql stable set search_path = public as $$
  select case when a.id is null then 'invalid_code' when not a.is_active then 'account_inactive' when a.code_status <> 'active' then 'code_revoked'
              when a.code_expires_at is not null and a.code_expires_at < now() then 'code_expired' end $$;

-- The person behind an access code (ambassadors) or an admin login (admins), before the chat password.
create or replace function public._chat_principal(p_code text) returns public.chat_users
language plpgsql security definer set search_path = public as $$
declare u public.chat_users; a public.ambassadors; ad public.admins;
begin
  if p_code is not null then
    a := public._amb(p_code);
    if a.id is null then u.name := a.full_name; return u; end if;
    insert into public.chat_users (kind, ambassador_id, name) values ('ambassador', a.id, a.full_name) on conflict (ambassador_id) do nothing;
    select * into u from public.chat_users where ambassador_id = a.id;
  else
    if not public.is_admin() then u.name := 'not_admin'; return u; end if;
    ad := public._admin_row();
    insert into public.chat_users (kind, admin_email, name) values ('admin', lower(ad.email), 'Birdboost team') on conflict (admin_email) do nothing;
    select * into u from public.chat_users where admin_email = lower(ad.email);
  end if;
  if not public._chat_on('enabled') then u.id := null; u.name := 'chat_off'; end if;
  return u;
end $$;

-- Checked at the start of every chat request.
create or replace function public._chat_me(p_token text) returns public.chat_ctx
language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx; s public.chat_sessions; u public.chat_users; a public.ambassadors; ad public.admins;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then c.err := 'chat_login'; return c; end if;
  select * into s from public.chat_sessions where token_hash = public._chat_hash(p_token);
  if not found then perform public._chat_log('unknown_session', true, null, null); c.err := 'chat_login'; return c; end if;
  select * into u from public.chat_users where id = s.user_id;
  if s.revoked_at is not null then
    if s.revoked_why <> 'logout' then perform public._chat_log('ended_session_used', s.ip is distinct from public._client_ip(), u.id, u.name, s.device); end if;
    c.err := 'chat_login'; return c;
  end if;
  if s.expires_at < now() or s.last_seen < now() - interval '14 days' or u.is_gone or u.pub_box is null then c.err := 'chat_login'; return c; end if;
  if u.kind = 'ambassador' then
    select * into a from public.ambassadors where id = u.ambassador_id;
    c.err := public._chat_amb_problem(a);
    if c.err is not null then return c; end if;
    if u.name <> a.full_name then update public.chat_users set name = a.full_name where id = u.id; u.name := a.full_name; end if;
  else
    -- Admins need their live admin login (with two-step, when it's set up) as well as the chat session.
    ad := public._admin_row();
    if not public.is_admin() or lower(ad.email) is distinct from u.admin_email then
      perform public._chat_log('admin_session_without_login', true, u.id, u.name);
      c.err := 'chat_login'; return c;
    end if;
  end if;
  if not public._chat_on('enabled') then c.err := 'chat_off'; return c; end if;
  if s.last_seen < now() - interval '15 seconds' then
    update public.chat_sessions set last_seen = now(), ip = public._client_ip() where id = s.id;
    update public.chat_users set last_seen = now() where id = u.id;
  end if;
  c.uid := u.id; c.sid := s.id; c.kind := u.kind; c.name := u.name; c.gen := u.key_gen; c.topic := s.topic;
  return c;
end $$;

-- Membership. A null answer means "not yours", and the attempt is logged.
create or replace function public._chat_member(c public.chat_ctx, p_conv uuid, p_what text) returns public.chat_members
language plpgsql security definer set search_path = public as $$
declare m public.chat_members;
begin
  select * into m from public.chat_members where conv_id = p_conv and user_id = c.uid and left_at is null;
  if not found then perform public._chat_log('denied_conversation', true, c.uid, c.name, p_what, p_conv::text); end if;
  return m;
end $$;
create or replace function public._chat_may(p_who text, p_role text) returns boolean language sql immutable set search_path = public as $$
  select coalesce(p_role = 'admin' or (p_role = 'mod' and p_who in ('mods', 'all')) or (p_role = 'member' and p_who = 'all'), false) $$;

create or replace function public._chat_minor(p_user uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select bool_or(p.age ~ '^\s*\d{1,2}\s*$' and trim(p.age)::int + floor(extract(epoch from now() - p.created_at) / 31557600) < 18)
    from public.applications p join public.chat_users u on u.ambassador_id = p.ambassador_id where u.id = p_user), false) $$;
create or replace function public._chat_dm_mode(u public.chat_users) returns text language sql stable security definer set search_path = public as $$
  select case when u.kind = 'admin' then 'all' when u.dm_mode is not null then u.dm_mode
              when public._chat_on('protect_minors') and public._chat_minor(u.id) then 'admins' else 'all' end $$;
create or replace function public._chat_dm_ok(p_a uuid, p_b uuid) returns boolean language plpgsql stable security definer set search_path = public as $$
declare a public.chat_users; b public.chat_users; ma text; mb text;
begin
  select * into a from public.chat_users where id = p_a; select * into b from public.chat_users where id = p_b;
  if a.id is null or b.id is null or a.id = b.id or a.is_gone or b.is_gone or b.pub_box is null then return false; end if;
  if exists (select 1 from public.chat_blocks where (user_id = p_a and blocked = p_b) or (user_id = p_b and blocked = p_a)) then return false; end if;
  if a.kind = 'ambassador' and b.kind = 'ambassador' and not public._chat_on('dm_enabled') then return false; end if;
  ma := public._chat_dm_mode(a); mb := public._chat_dm_mode(b);
  if ma = 'off' or mb = 'off' then return false; end if;
  return (ma = 'all' or b.kind = 'admin') and (mb = 'all' or a.kind = 'admin');
end $$;

create or replace function public._chat_person(p_user uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', u.id, 'name', u.name, 'team', u.kind = 'admin', 'gone', u.is_gone,
    'photo', case when a.show_publicly then a.photo_url end, 'gen', u.key_gen, 'box', u.pub_box, 'sign', u.pub_sign,
    'online', u.show_online and u.last_seen > now() - interval '75 seconds')
  from public.chat_users u left join public.ambassadors a on a.id = u.ambassador_id where u.id = p_user $$;

create or replace function public._chat_msg(m public.chat_messages) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_strip_nulls(jsonb_build_object('s', m.seq, 'k', m.kind, 'u', m.sender, 'g', m.sender_gen, 'c', m.client_id, 'e', m.epoch,
    'n', m.nonce, 'x', m.cipher, 'sig', m.sig, 'm', m.meta, 'at', m.created_at, 'del', m.deleted_at is not null, 'delmod', m.deleted_by is distinct from m.sender,
    'f', m.file_id, 'name', (select name from public.chat_users where id = m.sender),
    'sk', (select pub_sign from public.chat_user_keys k where k.user_id = m.sender and k.gen = m.sender_gen))) $$;

create or replace function public._chat_key(p_conv uuid, p_epoch int, p_user uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('e', e.epoch, 'by', e.creator, 'g', e.creator_gen, 'commit', e.commit_hash, 'sig', e.sig, 'sealed', w.sealed,
    'sk', (select pub_sign from public.chat_user_keys k where k.user_id = e.creator and k.gen = e.creator_gen))
  from public.chat_epochs e join public.chat_wraps w on w.conv_id = e.conv_id and w.epoch = e.epoch and w.user_id = p_user
  where e.conv_id = p_conv and e.epoch = p_epoch $$;

create or replace function public._chat_event(p_conv uuid, p_meta jsonb) returns void language plpgsql security definer set search_path = public as $$
declare v public.chat_convs;
begin
  update public.chat_convs set last_seq = last_seq + 1, last_at = now() where id = p_conv returning * into v;
  insert into public.chat_messages (conv_id, seq, kind, epoch, meta) values (p_conv, v.last_seq, 'event', v.epoch, p_meta);
end $$;

create or replace function public._chat_end_sessions(p_user uuid, p_why text, p_except uuid default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int; ids uuid[];
begin
  perform public._chat_poke(array[p_user], '{"k":"out"}');
  update public.chat_sessions set revoked_at = now(), revoked_why = p_why
   where user_id = p_user and revoked_at is null and id is distinct from p_except;
  get diagnostics n = row_count; return n;
end $$;

create or replace function public._chat_new_session(u public.chat_users, p_device text, p_how text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare tok text := public._chat_secret(); s public.chat_sessions; dev text := left(regexp_replace(coalesce(p_device, 'Unknown device'), '[^A-Za-z0-9 .,()/_-]', '', 'g'), 60);
  days int := coalesce(nullif(public._chat_cfg('session_days')::text, 'null')::int, 30); others int;
begin
  select count(*) into others from public.chat_sessions where user_id = u.id and revoked_at is null and expires_at > now();
  -- At most 6 phones or computers: the one used longest ago is logged out.
  update public.chat_sessions set revoked_at = now(), revoked_why = 'too_many' where id in (
    select id from public.chat_sessions where user_id = u.id and revoked_at is null order by last_seen desc offset 5);
  insert into public.chat_sessions (user_id, token_hash, topic, device, ip, expires_at)
  values (u.id, public._chat_hash(tok), 'chat-' || public._chat_secret(), dev, public._client_ip(), now() + make_interval(days => days)) returning * into s;
  update public.chat_users set last_seen = now() where id = u.id;
  perform public._chat_log(p_how, false, u.id, u.name, dev);
  if p_how <> 'setup' then
    insert into public.chat_alerts (user_id, kind, detail) values (u.id, 'new_login', dev);
    perform public._chat_poke(array[u.id], '{"k":"alert"}');
  end if;
  delete from public.chat_sessions where coalesce(revoked_at, expires_at) < now() - interval '90 days';
  return jsonb_build_object('token', tok, 'topic', s.topic, 'uid', u.id, 'expires', s.expires_at);
end $$;

-- ---------- Setting up, logging in, recovering ----------
create or replace function public.chat_hello(p_code text default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare u public.chat_users := public._chat_principal(p_code);
begin
  if u.id is null then return jsonb_build_object('error', u.name); end if;
  return jsonb_build_object('ready', u.pub_box is not null, 'salt', u.salt, 'name', u.name, 'team', u.kind = 'admin', 'uid', u.id, 'gen', u.key_gen);
end $$;

create or replace function public._chat_locked(p_user uuid) returns boolean language sql stable security definer set search_path = public as $$
  select (select count(*) from public.chat_log where user_id = p_user and kind = 'login_failed' and at > now() - interval '15 minutes') >= 5
      or (select count(*) from public.chat_log where user_id = p_user and kind = 'login_failed' and at > now() - interval '1 day') >= 30 $$;

create or replace function public.chat_setup(p_code text, p_name text, p_box text, p_sign text, p_salt text, p_proof text, p_sealed text,
  p_rproof text, p_rsealed text, p_device text default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare u public.chat_users := public._chat_principal(p_code); g record; nm text; sess jsonb;
begin
  if u.id is null then return jsonb_build_object('error', u.name); end if;
  select * into u from public.chat_users where id = u.id for update;
  if u.pub_box is not null then return jsonb_build_object('error', 'already_set_up'); end if;
  if not (public._chat_b64(p_box, 43, 43) and public._chat_b64(p_sign, 43, 43) and public._chat_b64(p_salt, 22, 22)
      and public._chat_b64(p_proof, 43, 43) and public._chat_b64(p_sealed, 60, 400) and public._chat_b64(p_rproof, 43, 43) and public._chat_b64(p_rsealed, 60, 400)) then
    return jsonb_build_object('error', 'bad_request'); end if;
  if u.kind = 'admin' then
    nm := left(trim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]<>]', '', 'g')), 40);
    if length(nm) < 2 then return jsonb_build_object('error', 'name_needed'); end if;
  else nm := u.name; end if;
  update public.chat_users set key_gen = key_gen + 1, name = nm, pub_box = p_box, pub_sign = p_sign, salt = p_salt,
    proof_hash = public._chat_hash(p_proof), sealed = p_sealed, rproof_hash = public._chat_hash(p_rproof), rsealed = p_rsealed, setup_at = now()
   where id = u.id returning * into u;
  insert into public.chat_user_keys (user_id, gen, pub_box, pub_sign) values (u.id, u.key_gen, p_box, p_sign);
  if u.kind = 'ambassador' and u.key_gen = 1 then
    for g in select id from public.chat_convs where kind = 'group' and auto_join and archived_at is null loop
      perform public._chat_g_add(g.id, array[u.id], null, 'Automatic');
    end loop;
  end if;
  sess := public._chat_new_session(u, p_device, 'setup');
  -- People already in a group with them can now pass on the key.
  perform public._chat_poke_conv(m.conv_id, '{"k":"gap"}', u.id) from public.chat_members m where m.user_id = u.id and m.left_at is null;
  return sess;
end $$;

create or replace function public.chat_login(p_code text, p_proof text, p_device text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u public.chat_users := public._chat_principal(p_code);
begin
  if u.id is null then return jsonb_build_object('error', u.name); end if;
  if u.pub_box is null then return jsonb_build_object('error', 'not_set_up'); end if;
  perform 1 from public.chat_users where id = u.id for update;   -- one try at a time, so tries can't race past the limit
  if public._chat_locked(u.id) then perform public._chat_log('login_locked', true, u.id, u.name); return jsonb_build_object('error', 'chat_locked'); end if;
  if not public._chat_b64(p_proof, 43, 43) or public._chat_hash(p_proof) <> u.proof_hash then
    perform public._chat_log('login_failed', false, u.id, u.name);
    return jsonb_build_object('error', 'wrong_password');
  end if;
  return public._chat_new_session(u, p_device, 'login') || jsonb_build_object('sealed', u.sealed);
end $$;

create or replace function public.chat_recover_open(p_code text, p_rproof text) returns jsonb language plpgsql security definer set search_path = public as $$
declare u public.chat_users := public._chat_principal(p_code);
begin
  if u.id is null then return jsonb_build_object('error', u.name); end if;
  if u.pub_box is null then return jsonb_build_object('error', 'not_set_up'); end if;
  perform 1 from public.chat_users where id = u.id for update;
  if public._chat_locked(u.id) then perform public._chat_log('login_locked', true, u.id, u.name); return jsonb_build_object('error', 'chat_locked'); end if;
  if not public._chat_b64(p_rproof, 43, 43) or public._chat_hash(p_rproof) <> u.rproof_hash then
    perform public._chat_log('login_failed', false, u.id, u.name, 'recovery code');
    return jsonb_build_object('error', 'wrong_recovery');
  end if;
  return jsonb_build_object('rsealed', u.rsealed, 'uid', u.id);
end $$;

create or replace function public.chat_recover_finish(p_code text, p_rproof text, p_salt text, p_proof text, p_sealed text, p_device text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb := public.chat_recover_open(p_code, p_rproof); u public.chat_users;
begin
  if r ? 'error' then return r; end if;
  if not (public._chat_b64(p_salt, 22, 22) and public._chat_b64(p_proof, 43, 43) and public._chat_b64(p_sealed, 60, 400)) then return jsonb_build_object('error', 'bad_request'); end if;
  update public.chat_users set salt = p_salt, proof_hash = public._chat_hash(p_proof), sealed = p_sealed where id = (r ->> 'uid')::uuid returning * into u;
  perform public._chat_end_sessions(u.id, 'password_reset');
  insert into public.chat_alerts (user_id, kind) values (u.id, 'password_changed');
  return public._chat_new_session(u, p_device, 'recovered');
end $$;

create or replace function public.chat_password(p_token text, p_old text, p_salt text, p_proof text, p_sealed text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); u public.chat_users;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  select * into u from public.chat_users where id = c.uid for update;
  if public._chat_locked(u.id) then return jsonb_build_object('error', 'chat_locked'); end if;
  if public._chat_hash(coalesce(p_old, '')) <> u.proof_hash then
    perform public._chat_log('login_failed', false, u.id, u.name, 'changing password'); return jsonb_build_object('error', 'wrong_password'); end if;
  if not (public._chat_b64(p_salt, 22, 22) and public._chat_b64(p_proof, 43, 43) and public._chat_b64(p_sealed, 60, 400)) then return jsonb_build_object('error', 'bad_request'); end if;
  update public.chat_users set salt = p_salt, proof_hash = public._chat_hash(p_proof), sealed = p_sealed where id = u.id;
  perform public._chat_end_sessions(u.id, 'password_changed', c.sid);
  perform public._chat_log('password_changed', false, u.id, u.name);
  insert into public.chat_alerts (user_id, kind) values (u.id, 'password_changed');
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.chat_new_recovery(p_token text, p_proof text, p_rproof text, p_rsealed text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); u public.chat_users;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  select * into u from public.chat_users where id = c.uid for update;
  if public._chat_locked(u.id) then return jsonb_build_object('error', 'chat_locked'); end if;
  if public._chat_hash(coalesce(p_proof, '')) <> u.proof_hash then
    perform public._chat_log('login_failed', false, u.id, u.name, 'new recovery code'); return jsonb_build_object('error', 'wrong_password'); end if;
  if not (public._chat_b64(p_rproof, 43, 43) and public._chat_b64(p_rsealed, 60, 400)) then return jsonb_build_object('error', 'bad_request'); end if;
  update public.chat_users set rproof_hash = public._chat_hash(p_rproof), rsealed = p_rsealed where id = u.id;
  perform public._chat_log('password_changed', false, u.id, u.name, 'new recovery code');
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.chat_logout(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.chat_sessions;
begin
  update public.chat_sessions set revoked_at = now(), revoked_why = 'logout'
   where token_hash = public._chat_hash(coalesce(p_token, '')) and revoked_at is null returning * into s;
  if s.id is not null then perform public._chat_log('logout', false, s.user_id, (select name from public.chat_users where id = s.user_id), s.device); end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.chat_my_sessions(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token);
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  return jsonb_build_object('sessions', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'device', s.device, 'net', public._chat_netmask(s.ip),
      'created', s.created_at, 'seen', s.last_seen, 'here', s.id = c.sid) order by (s.id = c.sid) desc, s.last_seen desc)
    from public.chat_sessions s where s.user_id = c.uid and s.revoked_at is null and s.expires_at > now()), '[]'),
    'logins', coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'at', l.at, 'device', l.target, 'net', public._chat_netmask(l.ip)) order by l.at desc)
      from (select * from public.chat_log where user_id = c.uid and kind in ('login', 'setup', 'recovered', 'login_failed', 'login_locked') order by at desc limit 15) l), '[]'),
    'show_online', (select show_online from public.chat_users where id = c.uid));
end $$;

-- p_session empty = every other device
create or replace function public.chat_revoke(p_token text, p_session uuid default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); n int;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  if p_session is null then n := public._chat_end_sessions(c.uid, 'signed_out_everywhere', c.sid);
  else
    perform public._chat_poke(array[c.uid], '{"k":"out"}');
    update public.chat_sessions set revoked_at = now(), revoked_why = 'revoked_by_user' where id = p_session and user_id = c.uid and revoked_at is null;
    get diagnostics n = row_count;
    if n = 0 then perform public._chat_log('denied_session', true, c.uid, c.name, 'revoke'); return jsonb_build_object('error', 'not_found'); end if;
  end if;
  perform public._chat_log('session_ended', false, c.uid, c.name, n || ' device(s)');
  return jsonb_build_object('ok', true, 'ended', n);
end $$;

create or replace function public.chat_prefs(p_token text, p_show_online boolean) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token);
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  update public.chat_users set show_online = coalesce(p_show_online, true) where id = c.uid;
  return jsonb_build_object('ok', true);
end $$;
create or replace function public.chat_alerts_seen(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token);
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  update public.chat_alerts set seen_at = now() where user_id = c.uid and seen_at is null;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- Inbox ----------
create or replace function public._chat_gap(p_conv uuid, p_user uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.chat_epochs e
    join public.chat_wraps mine on mine.conv_id = e.conv_id and mine.epoch = e.epoch and mine.user_id = p_user
    join public.chat_members m on m.conv_id = e.conv_id and m.left_at is null and m.from_epoch <= e.epoch and m.user_id <> p_user
    join public.chat_users u on u.id = m.user_id and u.pub_box is not null
    where e.conv_id = p_conv and not exists (select 1 from public.chat_wraps w where w.conv_id = e.conv_id and w.epoch = e.epoch and w.user_id = m.user_id)) $$;

create or replace function public.chat_sync(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); r jsonb;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  -- Everything up to now has reached this person's phone.
  with d as (update public.chat_members m set delivered_seq = v.last_seq from public.chat_convs v
              where v.id = m.conv_id and m.user_id = c.uid and m.left_at is null and m.delivered_seq < v.last_seq returning m.conv_id, v.kind)
  select jsonb_agg(conv_id) into r from d where kind = 'dm';
  if r is not null then perform public._chat_poke_conv(x::uuid, jsonb_build_object('k', 'seen', 'c', x), c.uid) from jsonb_array_elements_text(r) x; end if;
  return jsonb_build_object('uid', c.uid, 'name', c.name, 'team', c.kind = 'admin', 'topic', c.topic, 'gen', c.gen,
    'dms', public._chat_on('dm_enabled') or c.kind = 'admin', 'files', public._chat_on('files_enabled'),
    'alerts', coalesce((select jsonb_agg(jsonb_build_object('kind', a.kind, 'detail', a.detail, 'at', a.at) order by a.at desc)
                 from public.chat_alerts a where a.user_id = c.uid and a.seen_at is null and a.at > now() - interval '30 days'), '[]'),
    'convs', coalesce((select jsonb_agg(jsonb_build_object(
        'id', v.id, 'kind', v.kind, 'name', v.name, 'icon', v.icon, 'image', v.image, 'archived', v.archived_at is not null,
        'at', coalesce(l.created_at, v.created_at), 'last', case when l.seq is not null then public._chat_msg(l) end,
        'key', case when l.kind = 'msg' then public._chat_key(v.id, l.epoch, c.uid) end,
        'other', case when v.kind = 'dm' then public._chat_person(o.user_id) end,
        'other_read', o.read_seq, 'other_got', o.delivered_seq, 'muted', m.muted_until > now(), 'gap', public._chat_gap(v.id, c.uid),
        'unread', (select count(*) from public.chat_messages x where x.conv_id = v.id and x.seq > m.read_seq and x.kind = 'msg'
                    and x.deleted_at is null and x.sender <> c.uid and x.epoch >= m.from_epoch)) order by v.last_at desc)
      from public.chat_members m join public.chat_convs v on v.id = m.conv_id
      left join public.chat_members o on v.kind = 'dm' and o.conv_id = v.id and o.user_id <> c.uid
      left join lateral (select * from public.chat_messages x where x.conv_id = v.id and x.epoch >= m.from_epoch order by x.seq desc limit 1) l on true
      where m.user_id = c.uid and m.left_at is null and (v.kind = 'group' or l.seq is not null)), '[]'));
end $$;

create or replace function public.chat_people(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token);
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  return jsonb_build_object('people', coalesce((select jsonb_agg(public._chat_person(u.id) || jsonb_build_object('dm', public._chat_dm_ok(c.uid, u.id),
      'blocked', exists (select 1 from public.chat_blocks b where b.user_id = c.uid and b.blocked = u.id)) order by u.name)
    from public.chat_users u left join public.ambassadors a on a.id = u.ambassador_id
    where u.id <> c.uid and not u.is_gone and u.pub_box is not null and (u.kind = 'admin' or public._chat_amb_problem(a) is null)), '[]'));
end $$;

create or replace function public.chat_dm(p_token text, p_user uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); k text; v uuid;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  k := least(c.uid::text, p_user::text) || ':' || greatest(c.uid::text, p_user::text);
  select id into v from public.chat_convs where dm_key = k;
  if v is not null then return jsonb_build_object('id', v); end if;
  if not public._chat_dm_ok(c.uid, p_user) then return jsonb_build_object('error', 'dm_not_allowed'); end if;
  if not public._chat_rate(c.uid, 'new_dm', 20, interval '1 hour') then return jsonb_build_object('error', 'slow_down'); end if;
  insert into public.chat_convs (kind, dm_key) values ('dm', k) on conflict (dm_key) do nothing returning id into v;
  if v is null then select id into v from public.chat_convs where dm_key = k; return jsonb_build_object('id', v); end if;
  insert into public.chat_members (conv_id, user_id) values (v, c.uid), (v, p_user);
  return jsonb_build_object('id', v);
end $$;

-- ---------- One conversation ----------
create or replace function public.chat_conv(p_token text, p_conv uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; v public.chat_convs; other uuid;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'open'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  select * into v from public.chat_convs where id = p_conv;
  if v.kind = 'dm' then select user_id into other from public.chat_members where conv_id = v.id and user_id <> c.uid; end if;
  return jsonb_build_object('id', v.id, 'kind', v.kind, 'name', v.name, 'about', v.about, 'icon', v.icon, 'image', v.image, 'archived', v.archived_at is not null,
    'epoch', v.epoch, 'rekey', v.rekey, 'last_seq', v.last_seq, 'who_send', v.who_send, 'who_add', v.who_add, 'who_edit', v.who_edit, 'share_history', v.share_history,
    'role', m.role, 'muted', m.muted_until > now(), 'silenced', m.silenced, 'read_seq', m.read_seq,
    'blocked', other is not null and exists (select 1 from public.chat_blocks where user_id = c.uid and blocked = other),
    'can', jsonb_build_object(
      'send', v.archived_at is null and not m.silenced and case when v.kind = 'dm' then public._chat_dm_ok(c.uid, other) else public._chat_may(v.who_send, m.role) end,
      'add', v.kind = 'group' and v.archived_at is null and public._chat_may(v.who_add, m.role),
      'edit', v.kind = 'group' and v.archived_at is null and public._chat_may(v.who_edit, m.role),
      'mod', v.kind = 'group' and m.role in ('mod', 'admin'), 'admin', v.kind = 'group' and m.role = 'admin'),
    'members', (select jsonb_agg(public._chat_person(x.user_id) || jsonb_build_object('role', x.role, 'read', x.read_seq, 'got', x.delivered_seq, 'silenced', x.silenced) order by x.joined_at)
                  from public.chat_members x where x.conv_id = v.id and (x.left_at is null or v.kind = 'dm')),
    'keys', coalesce((select jsonb_agg(public._chat_key(v.id, w.epoch, c.uid)) from public.chat_wraps w where w.conv_id = v.id and w.user_id = c.uid), '[]'),
    'gap', public._chat_gap(v.id, c.uid));
end $$;

-- Newest first page, or the page before p_before, or everything after p_after.
create or replace function public.chat_history(p_token text, p_conv uuid, p_before bigint default null, p_after bigint default null, p_limit int default 50)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; n int := greatest(1, least(coalesce(p_limit, 50), 200));
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'read'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  if p_after is not null then
    return jsonb_build_object('messages', coalesce((select jsonb_agg(public._chat_msg(x) order by x.seq) from (select * from public.chat_messages
      where conv_id = p_conv and seq > p_after and epoch >= m.from_epoch order by seq limit n) x), '[]'));
  end if;
  return jsonb_build_object('messages', coalesce((select jsonb_agg(public._chat_msg(x) order by x.seq) from (select * from public.chat_messages
    where conv_id = p_conv and (p_before is null or seq < p_before) and epoch >= m.from_epoch order by seq desc limit n) x), '[]'));
end $$;

create or replace function public.chat_send(p_token text, p_conv uuid, p_client uuid, p_epoch int, p_nonce text, p_cipher text, p_sig text, p_file uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; v public.chat_convs; x public.chat_messages; other uuid;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'send'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  if p_client is null or not public._chat_b64(p_nonce, 32, 32) or not public._chat_b64(p_cipher, 22, 24000) or not public._chat_b64(p_sig, 86, 86) then
    return jsonb_build_object('error', 'bad_request'); end if;
  select * into v from public.chat_convs where id = p_conv for update;     -- one at a time, so the order is always the same for everyone
  select * into m from public.chat_members where conv_id = p_conv and user_id = c.uid and left_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  -- The same message sent twice (bad signal) is only saved once.
  select * into x from public.chat_messages where conv_id = p_conv and sender = c.uid and client_id = p_client;
  if found then return jsonb_build_object('seq', x.seq, 'at', x.created_at, 'again', true); end if;
  if v.archived_at is not null then return jsonb_build_object('error', 'archived'); end if;
  if v.kind = 'dm' then
    select user_id into other from public.chat_members where conv_id = v.id and user_id <> c.uid;
    if not public._chat_dm_ok(c.uid, other) then return jsonb_build_object('error', 'dm_not_allowed'); end if;
  elsif m.silenced or not public._chat_may(v.who_send, m.role) then
    perform public._chat_log('denied_group_action', true, c.uid, c.name, 'send', v.name);
    return jsonb_build_object('error', 'cannot_send');
  end if;
  if v.rekey or p_epoch is distinct from v.epoch then return jsonb_build_object('error', 'rekey'); end if;
  if (select count(*) from public.chat_messages where sender = c.uid and created_at > now() - interval '1 minute') >= 40 then
    perform public._chat_log('rate_limited', true, c.uid, c.name, 'messages'); return jsonb_build_object('error', 'slow_down'); end if;
  if p_file is not null then
    update public.chat_files set attached = true where id = p_file and conv_id = p_conv and uploader = c.uid and not attached;
    if not found then perform public._chat_log('denied_file', true, c.uid, c.name, 'attach'); return jsonb_build_object('error', 'bad_file'); end if;
  end if;
  update public.chat_convs set last_seq = last_seq + 1, last_at = clock_timestamp() where id = p_conv returning * into v;
  insert into public.chat_messages (conv_id, seq, sender, sender_gen, client_id, epoch, nonce, cipher, sig, file_id, created_at)
  values (p_conv, v.last_seq, c.uid, c.gen, p_client, p_epoch, p_nonce, p_cipher, p_sig, p_file, clock_timestamp()) returning * into x;
  update public.chat_members set read_seq = greatest(read_seq, x.seq), delivered_seq = greatest(delivered_seq, x.seq) where conv_id = p_conv and user_id = c.uid;
  perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'msg', 'c', p_conv));
  return jsonb_build_object('seq', x.seq, 'at', x.created_at);
end $$;

-- A new key for the conversation, locked separately for every current member.
create or replace function public.chat_rekey(p_token text, p_conv uuid, p_epoch int, p_commit text, p_sig text, p_wraps jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; v public.chat_convs; need text[]; got text[]; other uuid;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'rekey'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  if not public._chat_b64(p_commit, 43, 43) or not public._chat_b64(p_sig, 86, 86) or jsonb_typeof(p_wraps) is distinct from 'object' or length(p_wraps::text) > 400000 then
    return jsonb_build_object('error', 'bad_request'); end if;
  select * into v from public.chat_convs where id = p_conv for update;
  if v.kind = 'dm' then
    select user_id into other from public.chat_members where conv_id = v.id and user_id <> c.uid;
    if not public._chat_dm_ok(c.uid, other) then return jsonb_build_object('error', 'dm_not_allowed'); end if;
  elsif v.archived_at is not null or m.silenced or not public._chat_may(v.who_send, m.role) then return jsonb_build_object('error', 'cannot_send'); end if;
  if not v.rekey or p_epoch is distinct from v.epoch + 1 then return jsonb_build_object('error', 'stale'); end if;
  if not public._chat_rate(c.uid, 'rekey', 60, interval '1 hour') then return jsonb_build_object('error', 'slow_down'); end if;
  select array_agg(x.user_id::text order by x.user_id::text) into need from public.chat_members x join public.chat_users u on u.id = x.user_id
   where x.conv_id = p_conv and x.left_at is null and u.pub_box is not null;
  select array_agg(k order by k) into got from jsonb_object_keys(p_wraps) k;
  if need is distinct from got then return jsonb_build_object('error', 'stale'); end if;
  if exists (select 1 from jsonb_each(p_wraps) w join public.chat_users u on u.id::text = w.key
      where not public._chat_b64(w.value ->> 's', 107, 107) or (w.value ->> 'g') is distinct from u.key_gen::text) then return jsonb_build_object('error', 'stale'); end if;
  insert into public.chat_epochs (conv_id, epoch, creator, creator_gen, commit_hash, sig) values (p_conv, p_epoch, c.uid, c.gen, p_commit, p_sig);
  insert into public.chat_wraps (conv_id, epoch, user_id, gen, sealed)
  select p_conv, p_epoch, w.key::uuid, (w.value ->> 'g')::int, w.value ->> 's' from jsonb_each(p_wraps) w;
  update public.chat_convs set epoch = p_epoch, rekey = false where id = p_conv;
  return jsonb_build_object('ok', true);
end $$;

-- Members who should be able to read a key but don't have it yet (they joined, or set up their chat, later).
create or replace function public.chat_gaps(p_token text, p_conv uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'keys'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  return jsonb_build_object('gaps', coalesce((select jsonb_agg(jsonb_build_object('u', g.user_id, 'g', g.key_gen, 'box', g.pub_box, 'sign', g.pub_sign, 'e', g.epoch)) from (
    select x.user_id, u.key_gen, u.pub_box, u.pub_sign, e.epoch from public.chat_epochs e
      join public.chat_wraps mine on mine.conv_id = e.conv_id and mine.epoch = e.epoch and mine.user_id = c.uid
      join public.chat_members x on x.conv_id = e.conv_id and x.left_at is null and x.from_epoch <= e.epoch and x.user_id <> c.uid
      join public.chat_users u on u.id = x.user_id and u.pub_box is not null
     where e.conv_id = p_conv and not exists (select 1 from public.chat_wraps w where w.conv_id = e.conv_id and w.epoch = e.epoch and w.user_id = x.user_id)
     order by e.epoch desc limit 300) g), '[]'));
end $$;

create or replace function public.chat_share_keys(p_token text, p_conv uuid, p_items jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; n int; who uuid[];
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'keys'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 300 then return jsonb_build_object('error', 'bad_request'); end if;
  with ins as (
    insert into public.chat_wraps (conv_id, epoch, user_id, gen, sealed)
    select p_conv, e.epoch, u.id, u.key_gen, i ->> 's' from jsonb_array_elements(p_items) i
      join public.chat_users u on u.id::text = i ->> 'u' and u.key_gen::text = i ->> 'g' and u.pub_box is not null
      join public.chat_members x on x.conv_id = p_conv and x.user_id = u.id and x.left_at is null
      join public.chat_epochs e on e.conv_id = p_conv and e.epoch::text = i ->> 'e' and e.epoch >= x.from_epoch
      join public.chat_wraps mine on mine.conv_id = p_conv and mine.epoch = e.epoch and mine.user_id = c.uid   -- you can only pass on keys you have
     where public._chat_b64(i ->> 's', 107, 107)
    on conflict do nothing returning user_id)
  select count(*), array_agg(distinct user_id) into n, who from ins;
  if n > 0 then perform public._chat_poke(who, jsonb_build_object('k', 'keys', 'c', p_conv)); end if;
  return jsonb_build_object('ok', true, 'added', n);
end $$;

-- The key someone passed on doesn't match the signed fingerprint: drop it, so another member's phone sends the right one.
create or replace function public.chat_bad_key(p_token text, p_conv uuid, p_epoch int) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'keys'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  if not public._chat_rate(c.uid, 'bad_key', 20, interval '1 hour') then return jsonb_build_object('error', 'slow_down'); end if;
  delete from public.chat_wraps where conv_id = p_conv and epoch = p_epoch and user_id = c.uid;
  perform public._chat_log('bad_key', true, c.uid, c.name, null, p_conv::text);
  perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'gap', 'c', p_conv), c.uid);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.chat_read(p_token text, p_conv uuid, p_seq bigint) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'read'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  update public.chat_members x set read_seq = least(p_seq, v.last_seq), delivered_seq = greatest(delivered_seq, least(p_seq, v.last_seq))
    from public.chat_convs v where v.id = p_conv and x.conv_id = p_conv and x.user_id = c.uid and x.read_seq < least(p_seq, v.last_seq);
  if found then perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'seen', 'c', p_conv)); end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.chat_typing(p_token text, p_conv uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; v public.chat_convs; other uuid;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'typing'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  if m.typing_at > now() - interval '2 seconds' then return jsonb_build_object('ok', true); end if;
  select * into v from public.chat_convs where id = p_conv;
  if v.kind = 'dm' then
    select user_id into other from public.chat_members where conv_id = v.id and user_id <> c.uid;
    if not public._chat_dm_ok(c.uid, other) then return jsonb_build_object('ok', true); end if;
  elsif v.archived_at is not null or m.silenced or not public._chat_may(v.who_send, m.role) then return jsonb_build_object('ok', true); end if;
  update public.chat_members set typing_at = now() where conv_id = p_conv and user_id = c.uid;
  perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'typing', 'c', p_conv, 'u', c.uid), c.uid);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.chat_delete(p_token text, p_conv uuid, p_seq bigint) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; x public.chat_messages; v public.chat_convs;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'delete'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  select * into v from public.chat_convs where id = p_conv;
  select * into x from public.chat_messages where conv_id = p_conv and seq = p_seq and kind = 'msg' and epoch >= m.from_epoch for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if x.sender <> c.uid and not (v.kind = 'group' and m.role in ('mod', 'admin')) then
    perform public._chat_log('denied_group_action', true, c.uid, c.name, 'delete someone else''s message');
    return jsonb_build_object('error', 'not_allowed');
  end if;
  update public.chat_messages set nonce = null, cipher = null, sig = null, file_id = null, deleted_at = now(), deleted_by = c.uid
   where conv_id = p_conv and seq = p_seq and deleted_at is null;
  if x.file_id is not null then delete from public.chat_files where id = x.file_id; end if;
  if x.sender <> c.uid then perform public._chat_log('message_removed', false, c.uid, c.name, v.name); end if;
  perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'del', 'c', p_conv));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.chat_mute(p_token text, p_conv uuid, p_hours int) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'mute'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  update public.chat_members set muted_until = case when coalesce(p_hours, 0) <= 0 then null else now() + make_interval(hours => least(p_hours, 87600)) end
   where conv_id = p_conv and user_id = c.uid;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.chat_block(p_token text, p_user uuid, p_on boolean) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token);
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  if p_user = c.uid or not exists (select 1 from public.chat_users where id = p_user) then return jsonb_build_object('error', 'not_found'); end if;
  if p_on then insert into public.chat_blocks (user_id, blocked) values (c.uid, p_user) on conflict do nothing;
  else delete from public.chat_blocks where user_id = c.uid and blocked = p_user; end if;
  return jsonb_build_object('ok', true);
end $$;

-- Reports. What the reporter shares is locked for the admins who have chat set up.
create or replace function public.chat_report_keys(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token);
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  return jsonb_build_object('admins', coalesce((select jsonb_agg(public._chat_person(u.id)) from public.chat_users u join public.admins a on lower(a.email) = u.admin_email
    where u.kind = 'admin' and not u.is_gone and u.pub_box is not null and u.id <> c.uid), '[]'));
end $$;
create or replace function public.chat_report(p_token text, p_conv uuid, p_user uuid, p_reason text, p_nonce text default null, p_cipher text default null, p_wraps jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'report'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  if p_user = c.uid or not exists (select 1 from public.chat_members where conv_id = p_conv and user_id = p_user) then return jsonb_build_object('error', 'not_found'); end if;
  if coalesce(p_reason, '') not in ('harassment', 'unsafe', 'inappropriate', 'spam', 'other') then return jsonb_build_object('error', 'bad_request'); end if;
  if p_cipher is not null and (not public._chat_b64(p_nonce, 32, 32) or not public._chat_b64(p_cipher, 22, 200000) or jsonb_typeof(p_wraps) is distinct from 'object' or length(p_wraps::text) > 20000) then
    return jsonb_build_object('error', 'bad_request'); end if;
  if not public._chat_rate(c.uid, 'report', 10, interval '1 day') then return jsonb_build_object('error', 'slow_down'); end if;
  insert into public.chat_reports (reporter, reported, conv_id, reason, nonce, cipher, wraps) values (c.uid, p_user, p_conv, p_reason, p_nonce, p_cipher, p_wraps);
  perform public._chat_log('report', true, c.uid, c.name, (select name from public.chat_users where id = p_user), p_reason);
  return jsonb_build_object('ok', true);
end $$;

-- ---------- Photos and documents (scrambled before they arrive) ----------
create or replace function public.chat_file_put(p_token text, p_conv uuid, p_data text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; v public.chat_convs; b bytea; f uuid; other uuid;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'file'); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  if not public._chat_on('files_enabled') then return jsonb_build_object('error', 'files_off'); end if;
  select * into v from public.chat_convs where id = p_conv;
  if v.kind = 'dm' then
    select user_id into other from public.chat_members where conv_id = v.id and user_id <> c.uid;
    if not public._chat_dm_ok(c.uid, other) then return jsonb_build_object('error', 'dm_not_allowed'); end if;
  elsif v.archived_at is not null or m.silenced or not public._chat_may(v.who_send, m.role) then return jsonb_build_object('error', 'cannot_send'); end if;
  if length(coalesce(p_data, '')) > 4200000 then return jsonb_build_object('error', 'too_big'); end if;
  begin b := decode(p_data, 'base64'); exception when others then return jsonb_build_object('error', 'bad_file'); end;
  if octet_length(b) < 40 or octet_length(b) > 3146000 then return jsonb_build_object('error', 'too_big'); end if;
  if not public._chat_rate(c.uid, 'file', 40, interval '1 day') then return jsonb_build_object('error', 'slow_down'); end if;
  delete from public.chat_files where not attached and created_at < now() - interval '1 day';
  if (select coalesce(sum(size), 0) from public.chat_files) > 250000000 then
    perform public._chat_log('storage_full', true, null, null); return jsonb_build_object('error', 'storage_full'); end if;
  insert into public.chat_files (conv_id, uploader, size, data) values (p_conv, c.uid, octet_length(b), b) returning id into f;
  return jsonb_build_object('id', f);
end $$;

create or replace function public.chat_file_get(p_token text, p_file uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); f public.chat_files;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  select x.* into f from public.chat_files x join public.chat_messages g on g.file_id = x.id and g.deleted_at is null
    join public.chat_members m on m.conv_id = g.conv_id and m.user_id = c.uid and m.left_at is null and g.epoch >= m.from_epoch where x.id = p_file;
  if not found then perform public._chat_log('denied_file', true, c.uid, c.name, 'open'); return jsonb_build_object('error', 'not_found'); end if;
  return jsonb_build_object('data', translate(encode(f.data, 'base64'), E'\n', ''));
end $$;

-- ---------- Groups: the rules, shared by the portal and the admin page ----------
create or replace function public._chat_g_add(p_conv uuid, p_users uuid[], p_actor uuid, p_label text) returns int
language plpgsql security definer set search_path = public as $$
declare v public.chat_convs; u public.chat_users; n int := 0; hist boolean; fe int; names text[] := '{}';
begin
  select * into v from public.chat_convs where id = p_conv and kind = 'group' for update;
  if not found or v.archived_at is not null then return 0; end if;
  for u in select * from public.chat_users where id = any(p_users) and not is_gone loop
    if exists (select 1 from public.chat_members where conv_id = p_conv and user_id = u.id and left_at is null) then continue; end if;
    -- An admin who joins a group never gets what was said before, whatever the group's setting.
    hist := v.share_history and u.kind = 'ambassador';
    fe := case when hist or v.epoch = 0 then 0 else v.epoch + 1 end;
    insert into public.chat_members (conv_id, user_id, from_epoch, read_seq, delivered_seq, notified_seq) values (p_conv, u.id, fe, v.last_seq, v.last_seq, v.last_seq)
    on conflict (conv_id, user_id) do update set left_at = null, joined_at = now(), role = 'member', silenced = false, from_epoch = fe,
      read_seq = v.last_seq, delivered_seq = v.last_seq, notified_seq = v.last_seq, muted_until = null;
    if fe > v.epoch then update public.chat_convs set rekey = true where id = p_conv; end if;
    names := names || u.name; n := n + 1;
    perform public._chat_log('group_member_added', false, p_actor, p_label, v.name, u.name);
  end loop;
  if n > 0 then
    perform public._chat_event(p_conv, jsonb_build_object('a', 'add', 'by', p_label, 'who', to_jsonb(names[1:20]), 'n', n));
    perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'conv', 'c', p_conv));
  end if;
  return n;
end $$;

create or replace function public._chat_g_remove(p_conv uuid, p_user uuid, p_actor uuid, p_label text, p_why text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v public.chat_convs; nm text;
begin
  select * into v from public.chat_convs where id = p_conv and kind = 'group' for update;
  if not found then return false; end if;
  update public.chat_members set left_at = now(), role = 'member' where conv_id = p_conv and user_id = p_user and left_at is null;
  if not found then return false; end if;
  delete from public.chat_wraps where conv_id = p_conv and user_id = p_user;
  update public.chat_convs set rekey = true where id = p_conv;             -- they can't read anything sent from now on
  select name into nm from public.chat_users where id = p_user;
  perform public._chat_event(p_conv, jsonb_build_object('a', p_why, 'by', p_label, 'who', jsonb_build_array(nm)));
  perform public._chat_log(case p_why when 'left' then 'group_member_left' else 'group_member_removed' end, false, p_actor, p_label, v.name, nm);
  perform public._chat_poke(array[p_user], jsonb_build_object('k', 'conv', 'c', p_conv));
  perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'conv', 'c', p_conv));
  return true;
end $$;

create or replace function public._chat_g_check(p jsonb) returns text language sql immutable set search_path = public as $$
  select case when jsonb_typeof(p) is distinct from 'object' then 'bad_request'
    when p ? 'name' and length(trim(coalesce(p ->> 'name', ''))) not between 2 and 60 then 'group_name'
    when length(coalesce(p ->> 'about', '')) > 400 or length(coalesce(p ->> 'icon', '')) > 16 then 'bad_request'
    when coalesce(p ->> 'image', '') <> '' and (length(p ->> 'image') > 60000 or p ->> 'image' !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$') then 'bad_image'
    when coalesce(p ->> 'who_send', 'all') not in ('all', 'mods', 'admins') or coalesce(p ->> 'who_add', 'all') not in ('all', 'mods', 'admins')
      or coalesce(p ->> 'who_edit', 'all') not in ('all', 'mods', 'admins') then 'bad_request' end $$;

create or replace function public._chat_g_edit(p_conv uuid, p jsonb, p_full boolean, p_actor uuid, p_label text) returns text
language plpgsql security definer set search_path = public as $$
declare v public.chat_convs; w public.chat_convs; e text := public._chat_g_check(p);
begin
  if e is not null then return e; end if;
  select * into v from public.chat_convs where id = p_conv and kind = 'group' for update; if not found then return 'not_found'; end if;
  update public.chat_convs set
    name  = case when p ? 'name'  then trim(p ->> 'name') else name end,
    about = case when p ? 'about' then nullif(trim(p ->> 'about'), '') else about end,
    icon  = case when p ? 'icon'  then nullif(trim(p ->> 'icon'), '') else icon end,
    image = case when p ? 'image' then nullif(p ->> 'image', '') else image end,
    who_send = case when p_full then coalesce(p ->> 'who_send', who_send) else who_send end,
    who_add  = case when p_full then coalesce(p ->> 'who_add', who_add) else who_add end,
    who_edit = case when p_full then coalesce(p ->> 'who_edit', who_edit) else who_edit end,
    share_history = case when p_full and p ? 'share_history' then coalesce((p ->> 'share_history')::boolean, share_history) else share_history end
   where id = p_conv returning * into w;
  if w.name is distinct from v.name then perform public._chat_event(p_conv, jsonb_build_object('a', 'rename', 'by', p_label, 'name', w.name)); end if;
  if (w.who_send, w.who_add, w.who_edit, w.share_history) is distinct from (v.who_send, v.who_add, v.who_edit, v.share_history) then
    perform public._chat_event(p_conv, jsonb_build_object('a', 'rules', 'by', p_label));
    perform public._chat_log('group_rules_changed', false, p_actor, p_label, w.name, 'send: ' || w.who_send || ', add: ' || w.who_add || ', edit: ' || w.who_edit || ', history: ' || w.share_history);
  else perform public._chat_log('group_edited', false, p_actor, p_label, w.name); end if;
  perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'conv', 'c', p_conv));
  return null;
end $$;

create or replace function public._chat_g_role(p_conv uuid, p_user uuid, p_role text, p_actor uuid, p_label text) returns text
language plpgsql security definer set search_path = public as $$
declare v public.chat_convs; nm text;
begin
  if coalesce(p_role, '') not in ('member', 'mod', 'admin') then return 'bad_request'; end if;
  select * into v from public.chat_convs where id = p_conv and kind = 'group'; if not found then return 'not_found'; end if;
  update public.chat_members set role = p_role, silenced = false where conv_id = p_conv and user_id = p_user and left_at is null;
  if not found then return 'not_found'; end if;
  select name into nm from public.chat_users where id = p_user;
  perform public._chat_event(p_conv, jsonb_build_object('a', 'role', 'by', p_label, 'who', jsonb_build_array(nm), 'role', p_role));
  perform public._chat_log('group_role_changed', false, p_actor, p_label, v.name, nm || ': ' || p_role);
  perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'conv', 'c', p_conv));
  return null;
end $$;

-- What group admins, moderators and members can do from the portal.
create or replace function public.chat_group(p_token text, p_conv uuid, p_do text, p_user uuid default null, p_users uuid[] default null, p_data jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.chat_ctx := public._chat_me(p_token); m public.chat_members; t public.chat_members; v public.chat_convs; ok boolean := false; e text;
begin
  if c.err is not null then return jsonb_build_object('error', c.err); end if;
  m := public._chat_member(c, p_conv, 'group ' || left(p_do, 20)); if m.user_id is null then return jsonb_build_object('error', 'not_found'); end if;
  select * into v from public.chat_convs where id = p_conv;
  if v.kind <> 'group' then return jsonb_build_object('error', 'not_found'); end if;
  if p_do = 'leave' then perform public._chat_g_remove(p_conv, c.uid, c.uid, c.name, 'left'); return jsonb_build_object('ok', true); end if;
  if v.archived_at is not null then return jsonb_build_object('error', 'archived'); end if;
  if p_user is not null then
    select * into t from public.chat_members where conv_id = p_conv and user_id = p_user and left_at is null;
    if not found then return jsonb_build_object('error', 'not_found'); end if;
  end if;
  ok := coalesce(case p_do
    when 'add'     then public._chat_may(v.who_add, m.role)
    when 'edit'    then public._chat_may(v.who_edit, m.role)
    when 'remove'  then m.role = 'admin' and t.role <> 'admin' and p_user <> c.uid
    when 'role'    then m.role = 'admin' and t.role <> 'admin' and p_user <> c.uid and p_data ->> 'role' in ('member', 'mod')  -- only Birdboost admins choose group admins
    when 'silence' then m.role in ('admin', 'mod') and t.role = 'member' and p_user <> c.uid
    else false end, false);
  if not ok then
    perform public._chat_log('denied_group_action', true, c.uid, c.name, p_do, v.name); return jsonb_build_object('error', 'not_allowed'); end if;
  if not public._chat_rate(c.uid, 'group', 120, interval '1 hour') then return jsonb_build_object('error', 'slow_down'); end if;
  if p_do = 'add' then
    if coalesce(array_length(p_users, 1), 0) not between 1 and 100 then return jsonb_build_object('error', 'bad_request'); end if;
    perform public._chat_g_add(p_conv, array(select id from public.chat_users where id = any(p_users) and pub_box is not null), c.uid, c.name);
  elsif p_do = 'edit' then e := public._chat_g_edit(p_conv, p_data, m.role = 'admin', c.uid, c.name);
  elsif p_do = 'remove' then perform public._chat_g_remove(p_conv, p_user, c.uid, c.name, 'remove');
  elsif p_do = 'role' then e := public._chat_g_role(p_conv, p_user, p_data ->> 'role', c.uid, c.name);
  elsif p_do = 'silence' then
    update public.chat_members set silenced = coalesce((p_data ->> 'on')::boolean, true) where conv_id = p_conv and user_id = p_user;
    perform public._chat_log('group_member_silenced', false, c.uid, c.name, v.name, (select name from public.chat_users where id = p_user) || ': ' || coalesce(p_data ->> 'on', 'true'));
    perform public._chat_poke_conv(p_conv, jsonb_build_object('k', 'conv', 'c', p_conv));
  end if;
  if e is not null then return jsonb_build_object('error', e); end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- Admin page (needs an admin login; never returns messages) ----------
create or replace function public._chat_admin_label() returns text language sql stable security definer set search_path = public as $$
  select coalesce((select name from public.chat_users where admin_email = lower(auth.jwt() ->> 'email') and key_gen > 0), 'Birdboost team') $$;

create or replace function public.admin_chat_groups() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'about', v.about, 'icon', v.icon, 'image', v.image, 'archived', v.archived_at is not null,
        'who_send', v.who_send, 'who_add', v.who_add, 'who_edit', v.who_edit, 'share_history', v.share_history, 'auto_join', v.auto_join, 'created', v.created_at, 'last_at', v.last_at,
        'members', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'amb', u.ambassador_id, 'name', u.name, 'team', u.kind = 'admin', 'role', m.role, 'ready', u.pub_box is not null, 'silenced', m.silenced) order by m.role = 'admin' desc, m.role = 'mod' desc, u.name)
          from public.chat_members m join public.chat_users u on u.id = m.user_id where m.conv_id = v.id and m.left_at is null), '[]')) order by v.archived_at nulls first, v.name)
      from public.chat_convs v where v.kind = 'group'), '[]'),
    'people', coalesce((select jsonb_agg(p order by p ->> 'name') from (
        select jsonb_build_object('key', 'a:' || a.id, 'id', u.id, 'name', a.full_name, 'city', a.city, 'team', false, 'ready', coalesce(u.pub_box is not null, false),
            'dm', u.dm_mode, 'minor', coalesce(public._chat_minor(u.id), false) or exists (select 1 from public.applications p where p.ambassador_id = a.id and p.age ~ '^\s*\d{1,2}\s*$' and trim(p.age)::int < 18), 'seen', u.last_seen) p
          from public.ambassadors a left join public.chat_users u on u.ambassador_id = a.id where a.is_active
        union all
        select jsonb_build_object('key', 'u:' || u.id, 'id', u.id, 'name', u.name, 'team', true, 'ready', true, 'seen', u.last_seen)
          from public.chat_users u where u.kind = 'admin' and not u.is_gone and u.pub_box is not null) x), '[]'),
    'settings', (select value from public.private_config where key = 'chat'),
    'open_reports', (select count(*) from public.chat_reports where status = 'open'));
end $$;

create or replace function public.admin_chat_group_save(p_id uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; v uuid := p_id; who uuid; lbl text;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  lbl := public._chat_admin_label(); select id into who from public.chat_users where admin_email = lower(auth.jwt() ->> 'email');
  if v is null then
    e := public._chat_g_check(p); if e is null and not (p ? 'name') then e := 'group_name'; end if;
    if e is not null then raise exception '%', e; end if;
    insert into public.chat_convs (kind, name) values ('group', trim(p ->> 'name')) returning id into v;
    perform public._chat_event(v, jsonb_build_object('a', 'create', 'by', lbl, 'name', trim(p ->> 'name')));
    perform public._chat_log('group_created', false, who, auth.jwt() ->> 'email', trim(p ->> 'name'));
  end if;
  e := public._chat_g_edit(v, p, true, who, lbl); if e is not null then raise exception '%', e; end if;
  if p ? 'auto_join' then update public.chat_convs set auto_join = coalesce((p ->> 'auto_join')::boolean, false) where id = v; end if;
  if p ? 'archived' then
    update public.chat_convs set archived_at = case when (p ->> 'archived')::boolean then coalesce(archived_at, now()) end
     where id = v and (archived_at is not null) <> (p ->> 'archived')::boolean;
    if found then
      perform public._chat_event(v, jsonb_build_object('a', case when (p ->> 'archived')::boolean then 'archive' else 'reopen' end, 'by', lbl));
      perform public._chat_log(case when (p ->> 'archived')::boolean then 'group_archived' else 'group_reopened' end, false, who, auth.jwt() ->> 'email', (select name from public.chat_convs where id = v));
      perform public._chat_poke_conv(v, jsonb_build_object('k', 'conv', 'c', v));
    end if;
  end if;
  return jsonb_build_object('id', v);
end $$;

-- p_add: 'a:<ambassador id>' or 'u:<chat user id>' of an admin
create or replace function public.admin_chat_members(p_conv uuid, p_add text[] default null, p_remove uuid default null, p_role_user uuid default null, p_role text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare ids uuid[] := '{}'; k text; a public.ambassadors; x uuid; who uuid; lbl text; e text; n int := 0;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if not exists (select 1 from public.chat_convs where id = p_conv and kind = 'group') then raise exception 'not_found'; end if;
  lbl := public._chat_admin_label(); select id into who from public.chat_users where admin_email = lower(auth.jwt() ->> 'email');
  foreach k in array coalesce(p_add, '{}') loop
    x := null;
    if k like 'a:%' then
      select * into a from public.ambassadors where id::text = substr(k, 3) and is_active;
      if found then
        insert into public.chat_users (kind, ambassador_id, name) values ('ambassador', a.id, a.full_name) on conflict (ambassador_id) do nothing;
        select id into x from public.chat_users where ambassador_id = a.id;
      end if;
    elsif k like 'u:%' then select id into x from public.chat_users where id::text = substr(k, 3) and kind = 'admin' and not is_gone; end if;
    if x is not null then ids := ids || x; end if;
  end loop;
  if array_length(ids, 1) > 0 then n := public._chat_g_add(p_conv, ids, who, lbl); end if;
  if p_remove is not null then perform public._chat_g_remove(p_conv, p_remove, who, lbl, 'remove'); end if;
  if p_role_user is not null then e := public._chat_g_role(p_conv, p_role_user, p_role, who, lbl); if e is not null then raise exception '%', e; end if; end if;
  return jsonb_build_object('ok', true, 'added', n);
end $$;

create or replace function public.admin_chat_security() returns jsonb language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return jsonb_build_object(
    'counts', jsonb_build_object(
      'sessions', (select count(*) from public.chat_sessions where revoked_at is null and expires_at > now()),
      'online', (select count(*) from public.chat_users where last_seen > now() - interval '75 seconds'),
      'failed_24h', (select count(*) from public.chat_log where kind = 'login_failed' and at > now() - interval '1 day'),
      'wrong_codes_24h', (select count(*) from public.code_failures where tried_at > now() - interval '1 day'),
      'alerts_24h', (select count(*) from public.chat_log where alert and at > now() - interval '1 day'),
      'files_mb', (select round(coalesce(sum(size), 0) / 1048576.0, 1) from public.chat_files)),
    'sessions', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'user', u.id, 'name', u.name, 'team', u.kind = 'admin', 'device', s.device, 'net', public._chat_netmask(s.ip), 'created', s.created_at, 'seen', s.last_seen) order by s.last_seen desc)
      from public.chat_sessions s join public.chat_users u on u.id = s.user_id where s.revoked_at is null and s.expires_at > now()), '[]'),
    'admin_logins', coalesce((select jsonb_agg(jsonb_build_object('email', u.email, 'created', s.created_at) order by s.created_at desc)
      from auth.sessions s join auth.users u on u.id = s.user_id join public.admins a on lower(a.email) = lower(u.email)
      where s.created_at > now() - make_interval(secs => 3600 * coalesce(nullif(public._sec('admin_session_hours')::text, 'null')::numeric, 12)::float8)), '[]'),
    'logins',  public._chat_log_page(array['login', 'setup', 'recovered', 'logout', 'session_ended', 'sessions_ended_by_admin', 'password_changed', 'chat_reset'], 40),
    'failed',  public._chat_log_page(array['login_failed', 'login_locked'], 40),
    'groups',  public._chat_log_page(array['group_created', 'group_edited', 'group_rules_changed', 'group_member_added', 'group_member_removed', 'group_member_left', 'group_role_changed', 'group_member_silenced', 'group_archived', 'group_reopened', 'message_removed'], 60),
    'alerts',  coalesce((select jsonb_agg(jsonb_build_object('at', l.at, 'kind', l.kind, 'who', l.who, 'target', l.target, 'detail', case when l.kind not in ('denied_conversation', 'bad_key') then l.detail end, 'net', public._chat_netmask(l.ip)) order by l.at desc)
      from (select * from public.chat_log where alert order by at desc limit 60) l), '[]'),
    'reports', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'at', r.created_at, 'reason', r.reason, 'status', r.status, 'reporter', a.name, 'reported', b.name, 'reported_id', b.id,
        'where', case when v.kind = 'group' then v.name else 'Private chat' end, 'nonce', r.nonce, 'cipher', r.cipher, 'closed_by', r.closed_by,
        'sealed', r.wraps ->> (select id::text from public.chat_users where admin_email = lower(auth.jwt() ->> 'email'))) order by r.status = 'open' desc, r.created_at desc)
      from (select * from public.chat_reports order by status = 'open' desc, created_at desc limit 40) r left join public.chat_users a on a.id = r.reporter
        left join public.chat_users b on b.id = r.reported left join public.chat_convs v on v.id = r.conv_id), '[]'));
end $$;
create or replace function public._chat_log_page(p_kinds text[], p_n int) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'kind', l.kind, 'who', l.who, 'target', l.target, 'detail', l.detail, 'net', public._chat_netmask(l.ip)) order by l.at desc), '[]')
    from (select * from public.chat_log where kind = any(p_kinds) order by at desc limit p_n) l $$;

create or replace function public.admin_chat_do(p_do text, p_id uuid default null, p_value text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u public.chat_users; n int; m record; em text := auth.jwt() ->> 'email';
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_do = 'end_session' then
    select x.* into u from public.chat_users x join public.chat_sessions s on s.user_id = x.id where s.id = p_id and s.revoked_at is null;
    if not found then raise exception 'not_found'; end if;
    perform public._chat_poke(array[u.id], '{"k":"out"}');   -- before ending it: ended sessions aren't told anything
    update public.chat_sessions set revoked_at = now(), revoked_why = 'ended_by_admin' where id = p_id;
    perform public._chat_log('sessions_ended_by_admin', false, null, em, u.name);
  elsif p_do = 'end_all' then
    select * into u from public.chat_users where id = p_id; if not found then raise exception 'not_found'; end if;
    perform public._chat_end_sessions(u.id, 'ended_by_admin'); perform public._chat_log('sessions_ended_by_admin', false, null, em, u.name, 'all devices');
  elsif p_do = 'close_report' then
    update public.chat_reports set status = 'closed', closed_by = em, closed_at = now() where id = p_id;
  elsif p_do = 'dm_mode' then
    if not public.is_owner() then raise exception 'owner_with_two_step_required'; end if;
    if coalesce(p_value, '') not in ('', 'all', 'admins', 'off') then raise exception 'bad_request'; end if;
    update public.chat_users set dm_mode = nullif(p_value, '') where id = p_id and kind = 'ambassador' returning * into u;
    if u.id is null then raise exception 'not_found'; end if;
    perform public._chat_log('private_chat_rule', false, null, em, u.name, coalesce(nullif(p_value, ''), 'automatic'));
  elsif p_do = 'reset' then
    -- Forgot both the chat password and the recovery code: start again with new keys. Old messages stay locked for good.
    if not public.is_owner() then raise exception 'owner_with_two_step_required'; end if;
    select * into u from public.chat_users where id = p_id for update; if not found or u.pub_box is null then raise exception 'not_found'; end if;
    perform public._chat_end_sessions(u.id, 'chat_reset');
    update public.chat_users set pub_box = null, pub_sign = null, salt = null, proof_hash = null, sealed = null, rproof_hash = null, rsealed = null where id = u.id;
    delete from public.chat_wraps where user_id = u.id;
    for m in select x.conv_id from public.chat_members x where x.user_id = u.id and x.left_at is null loop
      update public.chat_members x set from_epoch = v.epoch + 1, read_seq = v.last_seq, delivered_seq = v.last_seq, notified_seq = v.last_seq
        from public.chat_convs v where v.id = m.conv_id and x.conv_id = m.conv_id and x.user_id = u.id;
      update public.chat_convs set rekey = true where id = m.conv_id;
      perform public._chat_event(m.conv_id, jsonb_build_object('a', 'newkey', 'who', jsonb_build_array(u.name)));
      perform public._chat_poke_conv(m.conv_id, jsonb_build_object('k', 'conv', 'c', m.conv_id));
    end loop;
    perform public._chat_log('chat_reset', true, u.id, em, u.name);
  else raise exception 'bad_request'; end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_chat_settings(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare cur jsonb;
begin
  if not public.is_owner() then raise exception 'owner_with_two_step_required'; end if;
  select value into cur from public.private_config where key = 'chat';
  cur := cur || jsonb_build_object('enabled', coalesce((p ->> 'enabled')::boolean, true), 'dm_enabled', coalesce((p ->> 'dm_enabled')::boolean, true),
    'files_enabled', coalesce((p ->> 'files_enabled')::boolean, true), 'protect_minors', coalesce((p ->> 'protect_minors')::boolean, true),
    'session_days', greatest(1, least(coalesce((p ->> 'session_days')::int, 30), 90)));
  update public.private_config set value = cur where key = 'chat';
  perform public._chat_log('chat_settings_changed', true, null, auth.jwt() ->> 'email', null, cur::text);
  return cur;
end $$;

-- ---------- When an account changes elsewhere ----------
create or replace function public._chat_gone(p_user uuid) returns void language plpgsql security definer set search_path = public as $$
declare m record; nm text;
begin
  select name into nm from public.chat_users where id = p_user;
  perform public._chat_end_sessions(p_user, 'account_removed');
  for m in select x.conv_id, v.kind from public.chat_members x join public.chat_convs v on v.id = x.conv_id where x.user_id = p_user and x.left_at is null loop
    if m.kind = 'group' then perform public._chat_g_remove(m.conv_id, p_user, null, 'Birdboost team', 'remove');
    else update public.chat_members set left_at = now() where conv_id = m.conv_id and user_id = p_user; update public.chat_convs set rekey = true where id = m.conv_id; end if;
  end loop;
  delete from public.chat_wraps where user_id = p_user;
  update public.chat_users set is_gone = true, admin_email = null, ambassador_id = null, pub_box = null, pub_sign = null, salt = null, proof_hash = null, sealed = null, rproof_hash = null, rsealed = null where id = p_user;
end $$;
create or replace function public._chat_on_amb() returns trigger language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  if tg_op = 'DELETE' then
    select id into u from public.chat_users where ambassador_id = old.id; if u is not null then perform public._chat_gone(u); end if; return old;
  end if;
  if new.access_code is distinct from old.access_code or (old.is_active and not new.is_active) or new.code_status <> 'active' and old.code_status = 'active' then
    select id into u from public.chat_users where ambassador_id = new.id;
    if u is not null then perform public._chat_end_sessions(u, 'access_changed'); end if;
  end if;
  return new;
end $$;
drop trigger if exists chat_on_amb_del on public.ambassadors;
create trigger chat_on_amb_del before delete on public.ambassadors for each row execute function public._chat_on_amb();
drop trigger if exists chat_on_amb_upd on public.ambassadors;
create trigger chat_on_amb_upd after update of access_code, is_active, code_status on public.ambassadors for each row execute function public._chat_on_amb();
create or replace function public._chat_on_admin() returns trigger language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  if tg_op = 'UPDATE' and lower(new.email) = lower(old.email) then return null; end if;
  select id into u from public.chat_users where admin_email = lower(old.email); if u is not null then perform public._chat_gone(u); end if; return null;
end $$;
drop trigger if exists chat_on_admin on public.admins;
create trigger chat_on_admin after delete or update of email on public.admins for each row execute function public._chat_on_admin();

-- ---------- Lock-screen notifications: who wrote, never what ----------
create or replace function public._chat_push() returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb := '[]'; r2 jsonb := '[]';
begin
  with due as (
    select m.conv_id, m.user_id, u.ambassador_id, v.kind, v.name, v.last_seq,
           (select s.name from public.chat_messages x join public.chat_users s on s.id = x.sender
             where x.conv_id = m.conv_id and x.kind = 'msg' and x.sender <> m.user_id and x.seq > greatest(m.read_seq, m.notified_seq) and x.deleted_at is null and x.epoch >= m.from_epoch
             order by x.seq desc limit 1) sender
      from public.chat_members m join public.chat_convs v on v.id = m.conv_id join public.chat_users u on u.id = m.user_id join public.ambassadors a on a.id = u.ambassador_id
     where m.left_at is null and v.last_seq > greatest(m.read_seq, m.notified_seq) and (m.muted_until is null or m.muted_until < now())
       and coalesce(u.last_seen, 'epoch') < now() - interval '45 seconds' and public._chat_amb_problem(a) is null and public._chat_on('enabled')
       and exists (select 1 from public.push_subscriptions p where p.ambassador_id = a.id)),
  mark as (update public.chat_members m set notified_seq = d.last_seq from due d where d.sender is not null and m.conv_id = d.conv_id and m.user_id = d.user_id
             and m.notified_seq < d.last_seq returning m.conv_id, m.user_id)
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'p256dh', p.p256dh, 'auth', p.auth, 'title', case when d.kind = 'dm' then 'Message from ' || d.sender else d.name end,
      'body', case when d.kind = 'dm' then 'Open the chat to read it.' else 'New message from ' || d.sender end, 'url', '/portal/#chat', 'tag', 'chat-' || d.conv_id, 'image', null)), '[]') into r
    from due d join mark k on k.conv_id = d.conv_id and k.user_id = d.user_id join public.push_subscriptions p on p.ambassador_id = d.ambassador_id;
  with al as (update public.chat_alerts set pushed_at = now() where pushed_at is null and seen_at is null and at > now() - interval '1 hour' returning user_id, kind, detail, id)
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'p256dh', p.p256dh, 'auth', p.auth,
      'title', case al.kind when 'new_login' then 'New login to your chat' else 'Your chat password was changed' end,
      'body', case al.kind when 'new_login' then coalesce(al.detail, 'A new device') || '. Not you? Open Chat, then Security.' else 'Not you? Tell a Birdboost admin now.' end,
      'url', '/portal/#chat', 'tag', 'chatsec-' || al.id, 'image', null)), '[]') into r2
    from al join public.chat_users u on u.id = al.user_id join public.push_subscriptions p on p.ambassador_id = u.ambassador_id;
  return r || r2;
exception when others then return '[]';   -- a chat problem must never stop the other notifications
end $$;
-- Adds the chat to what the notification sender already collects.
do $$ begin
  if to_regprocedure('public._push_claim_core()') is null then alter function public.push_claim() rename to _push_claim_core; end if;
end $$;
create or replace function public.push_claim() returns jsonb language sql security definer set search_path = public as $$
  select coalesce(public._push_claim_core(), '[]'::jsonb) || public._chat_push() $$;
revoke all on function public._push_claim_core() from public, anon, authenticated, service_role;
revoke all on function public.push_claim() from public, anon, authenticated;
grant execute on function public.push_claim() to service_role;
drop trigger if exists push_poke on public.chat_messages;
create trigger push_poke after insert on public.chat_messages for each statement execute function public._push_poke();
drop trigger if exists push_poke on public.chat_alerts;
create trigger push_poke after insert on public.chat_alerts for each statement execute function public._push_poke();

-- ---------- Who may call what ----------
do $$ declare f record; begin
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like '\_chat\_%' or p.proname like 'chat\_%' or p.proname like 'admin\_chat\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname like 'chat\_%' then execute format('grant execute on function %s to anon, authenticated', f.sig);
    elsif f.proname like 'admin\_chat\_%' then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
select 'The secure chat is ready' as done;
