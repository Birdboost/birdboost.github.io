-- =====================================================================
--  BIRDBOOST · fix: applications not showing in the admin page
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  Safe to run again. At the end it shows a short report.
-- =====================================================================

-- Helpers the application form needs
create or replace function public._client_ip() returns text
language plpgsql stable as $$
declare h json;
begin
  begin h := nullif(current_setting('request.headers', true), '')::json;
  exception when others then h := null; end;
  return coalesce(h ->> 'cf-connecting-ip', split_part(h ->> 'x-forwarded-for', ',', 1), 'unknown');
end $$;
create or replace function public._txt(t text, n int) returns text
language sql immutable as $$ select nullif(left(trim(coalesce(t, '')), n), '') $$;

-- The list itself
create table if not exists public.applications (
  id          uuid primary key default gen_random_uuid(),
  full_name   text not null,
  age         text,
  city        text,
  phone       text,
  email       text,
  handles     text,
  answers     jsonb,                  -- everything else from the form, as sent
  source      text,
  status      text not null default 'new' check (status in ('new','shortlisted','approved','declined')),
  ambassador_id uuid references public.ambassadors(id) on delete set null,
  ip          text,
  created_at  timestamptz not null default now()
);
alter table public.applications enable row level security;
drop policy if exists admin_all on public.applications;
create policy admin_all on public.applications for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.applications to authenticated;
revoke all on public.applications from anon;

-- What the website calls when someone applies
create or replace function public.public_apply(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ip text := public._client_ip();
begin
  if coalesce(trim(p->>'name'), '') = '' then return jsonb_build_object('error', 'missing_name'); end if;
  -- Spam guard: 20 an hour from one connection. Skipped when the connection
  -- can't be told apart ('unknown'), so real applicants are never blocked.
  if v_ip <> 'unknown' and (select count(*) from public.applications where ip = v_ip and created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.applications (full_name, age, city, phone, email, handles, answers, source, ip)
  values (left(trim(p->>'name'), 120), public._txt(p->>'age', 20), public._txt(p->>'city', 80),
          public._txt(p->>'whatsapp', 40), public._txt(p->>'email', 160), public._txt(p->>'handles', 300),
          p - 'name' - 'age' - 'city' - 'whatsapp' - 'email' - 'handles', public._txt(p->>'source', 120), v_ip);
  return jsonb_build_object('ok', true);
end $$;
revoke execute on function public.public_apply(jsonb) from public;
grant  execute on function public.public_apply(jsonb) to anon, authenticated;

-- Self-test: send a pretend application, check it arrived, then remove it.
drop table if exists _apply_test;
create temp table _apply_test as select public.public_apply('{"name":"Setup test, delete me"}'::jsonb) as result;
delete from public.applications where full_name = 'Setup test, delete me';
select (select result::text from _apply_test) as test_result,
       (select count(*) from public.applications) as applications_saved,
       (select string_agg(full_name || ' (' || to_char(created_at at time zone 'Africa/Harare', 'DD Mon') || ')', ', ')
          from (select full_name, created_at from public.applications order by created_at desc limit 5) x) as latest_five;
