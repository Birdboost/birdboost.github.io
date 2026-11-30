-- =====================================================================
--  BIRDBOOST  ·  update 7: personal ambassador invitations
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It's safe to run again.
--
--  What it adds:
--   * An "Invitations" list. Each invitation has a name, a link name
--     (birdboost.github.io/invite/john), an optional personal message,
--     who it's from, and a status: draft, sent, opened, applied, closed.
--   * The invitation page reads it, so the page greets the person by name.
--   * When someone opens their invitation, it's marked "opened".
--     When they apply from it, it's marked "applied".
--   * The invitation page's wording (benefits, expectations and so on)
--     can be changed in the admin page under Invitations > Page wording.
-- =====================================================================

create table if not exists public.invites (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 2 and 40),
  name            text not null check (length(trim(name)) between 1 and 60),
  message         text check (message is null or length(message) <= 600),
  inviter         text check (inviter is null or length(inviter) <= 60),
  phone           text,                 -- optional WhatsApp number, only admins see it
  note            text,                 -- only admins see it
  status          text not null default 'draft' check (status in ('draft','sent','opened','applied','closed')),
  open_count      int  not null default 0,
  sent_at         timestamptz,
  first_opened_at timestamptz,
  last_opened_at  timestamptz,
  applied_at      timestamptz,
  created_at      timestamptz not null default now()
);

-- Admins only. The public page goes through public_invite() below.
alter table public.invites enable row level security;
drop policy if exists admin_all on public.invites;
create policy admin_all on public.invites for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.invites from anon;
grant select, insert, update, delete on public.invites to authenticated;

-- Wording for the invitation page (empty = use the wording built into the page).
insert into public.settings (key, value) values ('invite_page', null)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- PUBLIC: what the invitation page can read.
-- Gives only the name, message and who it's from (never the phone
-- number or notes). Closed invitations show the general version.
-- p_track = false is used by the admin "Preview" so it doesn't count.
-- ---------------------------------------------------------------------
create or replace function public.public_invite(p_slug text default null, p_track boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_slug text := lower(left(regexp_replace(coalesce(p_slug, ''), '[^A-Za-z0-9-]', '', 'g'), 40));
  v public.invites;
  v_page jsonb;
begin
  begin
    v_page := nullif((select value from public.settings where key = 'invite_page'), '')::jsonb;
  exception when others then v_page := null; end;

  if v_slug <> '' then
    select * into v from public.invites where slug = v_slug and status <> 'closed';
    if found and p_track then
      update public.invites
         set open_count = open_count + 1,
             first_opened_at = coalesce(first_opened_at, now()),
             last_opened_at = now(),
             status = case when status in ('draft','sent') then 'opened' else status end
       where id = v.id;
    end if;
  end if;

  return jsonb_build_object(
    'invite', case when v.id is null then null else
      jsonb_build_object('slug', v.slug, 'name', v.name, 'message', v.message, 'inviter', v.inviter) end,
    'page', v_page);
end $$;
revoke all on function public.public_invite(text, boolean) from public;
grant execute on function public.public_invite(text, boolean) to anon, authenticated;

-- ---------------------------------------------------------------------
-- When an application arrives from an invitation link
-- (the Apply button adds ?src=invite&ref=<link name>), mark it "applied".
-- ---------------------------------------------------------------------
create or replace function public._invite_applied() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if lower(coalesce(new.source, '')) = 'invite' and coalesce(new.answers->>'ref', '') <> '' then
    update public.invites
       set status = case when status = 'closed' then status else 'applied' end,
           applied_at = coalesce(applied_at, now())
     where slug = lower(new.answers->>'ref');
  end if;
  return new;
end $$;

do $$
begin
  if to_regclass('public.applications') is not null then
    execute 'drop trigger if exists invite_applied on public.applications';
    execute 'create trigger invite_applied after insert on public.applications
             for each row execute function public._invite_applied()';
  end if;
end $$;
