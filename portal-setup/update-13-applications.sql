-- Update 13: make sure every real application from the website is saved.
-- Safe to run more than once. Supabase > SQL Editor > New query > paste > Run.
--
-- The spam guard (20 applications an hour from one connection) now only
-- counts a connection when Supabase can tell people apart. When it can't,
-- only the site-wide limit (300 an hour) applies, so a busy morning of
-- invitations can never block real applicants.

create or replace function public.public_apply(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ip text := public._client_ip(); h json; v_cf boolean := false;
begin
  if jsonb_typeof(p) <> 'object' or pg_column_size(p) > 20000 then return jsonb_build_object('error', 'too_big'); end if;
  if coalesce(trim(p->>'name'), '') = '' then return jsonb_build_object('error', 'missing_name'); end if;
  begin h := nullif(current_setting('request.headers', true), '')::json;
  exception when others then h := null; end;
  v_cf := coalesce(trim(h ->> 'cf-connecting-ip'), '') <> '';
  if v_cf and (select count(*) from public.applications where ip = v_ip and created_at > now() - interval '1 hour') >= 20 then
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
revoke execute on function public.public_apply(jsonb) from public;
grant  execute on function public.public_apply(jsonb) to anon, authenticated;

notify pgrst, 'reload schema';

-- Shows the 8 newest applications, so you can see straight away what came in.
select full_name as name, status, coalesce(source, 'website') as came_from,
       to_char(created_at at time zone 'Africa/Harare', 'DD Mon HH24:MI') as when_harare
from public.applications order by created_at desc limit 8;
