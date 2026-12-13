-- =====================================================================
--  BIRDBOOST  ·  update 10: detailed tasks and campaigns, with progress
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It's safe to run again. Run update 5 (the Flock and the community)
--  first if you use campaigns.
--
--  What it does:
--   * Tasks and campaigns can have steps (a checklist), a reward, what
--     to send back, and a photo or link.
--   * When an ambassador opens one, starts it, or ticks off a step, it's
--     saved. They see their progress in the portal, and you see who has
--     opened, started and finished each one in the admin page.
-- =====================================================================

-- More detail on tasks
alter table public.tasks add column if not exists steps      text;   -- one step per line
alter table public.tasks add column if not exists reward     text;
alter table public.tasks add column if not exists proof_hint text;   -- what to send back
alter table public.tasks add column if not exists image_url  text;

-- Each ambassador's progress on a task (done is still in task_done)
create table if not exists public.task_progress (
  task_id        uuid not null references public.tasks(id) on delete cascade,
  ambassador_id  uuid not null references public.ambassadors(id) on delete cascade,
  opened_at      timestamptz,
  started_at     timestamptz,
  steps_done     int[] not null default '{}',
  updated_at     timestamptz not null default now(),
  primary key (task_id, ambassador_id)
);
alter table public.task_progress enable row level security;
drop policy if exists admin_all on public.task_progress;
create policy admin_all on public.task_progress for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.task_progress from anon;
grant select, insert, update, delete on public.task_progress to authenticated;

-- The same for campaigns (only if update 5 has been run)
do $$ begin
  if to_regclass('public.campaigns') is not null then
    alter table public.campaigns add column if not exists steps      text;
    alter table public.campaigns add column if not exists reward     text;
    alter table public.campaigns add column if not exists proof_hint text;
    alter table public.campaigns add column if not exists link       text;
    create table if not exists public.campaign_progress (
      campaign_id    uuid not null references public.campaigns(id) on delete cascade,
      ambassador_id  uuid not null references public.ambassadors(id) on delete cascade,
      opened_at      timestamptz,
      started_at     timestamptz,
      steps_done     int[] not null default '{}',
      updated_at     timestamptz not null default now(),
      primary key (campaign_id, ambassador_id)
    );
    alter table public.campaign_progress enable row level security;
    drop policy if exists admin_all on public.campaign_progress;
    create policy admin_all on public.campaign_progress for all to authenticated
      using (public.is_admin()) with check (public.is_admin());
    revoke all on public.campaign_progress from anon;
    grant select, insert, update, delete on public.campaign_progress to authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- What the portal reads: the extra detail and the ambassador's own progress.
-- ---------------------------------------------------------------------
create or replace function public.amb_details(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code); v_camps jsonb := '{}'::jsonb;
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  if to_regclass('public.campaign_progress') is not null then
    execute $q$
      select coalesce(jsonb_object_agg(c.id, jsonb_build_object(
               'steps', c.steps, 'reward', c.reward, 'proof_hint', c.proof_hint, 'link', c.link,
               'opened_at', p.opened_at, 'started_at', p.started_at, 'steps_done', coalesce(to_jsonb(p.steps_done), '[]'::jsonb))), '{}'::jsonb)
        from public.campaigns c left join public.campaign_progress p on p.campaign_id = c.id and p.ambassador_id = $1$q$
      into v_camps using me.id;
  end if;
  return jsonb_build_object(
    'tasks', (select coalesce(jsonb_object_agg(t.id, jsonb_build_object(
               'steps', t.steps, 'reward', t.reward, 'proof_hint', t.proof_hint, 'image_url', t.image_url,
               'opened_at', p.opened_at, 'started_at', p.started_at, 'steps_done', coalesce(to_jsonb(p.steps_done), '[]'::jsonb))), '{}'::jsonb)
              from public.tasks t left join public.task_progress p on p.task_id = t.id and p.ambassador_id = me.id
             where t.is_open or p.task_id is not null
                or exists (select 1 from public.task_done d where d.task_id = t.id and d.ambassador_id = me.id)),
    'campaigns', v_camps);
end $$;

-- Open, start, or tick a step.  p_kind: 'task' or 'campaign'.
-- p_action: 'open', 'start', 'unstart', or 'step' (with p_step, counted from 0, and p_checked).
create or replace function public.amb_progress(p_code text, p_kind text, p_id uuid, p_action text,
                                               p_step int default null, p_checked boolean default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code); v_tbl text; v_col text; v_ok boolean;
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  if p_kind = 'task' then
    v_tbl := 'task_progress'; v_col := 'task_id';
    select exists (select 1 from public.tasks where id = p_id) into v_ok;
  elsif p_kind = 'campaign' and to_regclass('public.campaign_progress') is not null then
    v_tbl := 'campaign_progress'; v_col := 'campaign_id';
    execute 'select exists (select 1 from public.campaigns where id = $1)' into v_ok using p_id;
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
    -- Ticking a step also counts as starting.
    execute format('update public.%I set
                      steps_done = case when $3 then (select array_agg(distinct x order by x) from unnest(array_append(steps_done, $4)) x)
                                        else array_remove(steps_done, $4) end,
                      started_at = case when $3 then coalesce(started_at, now()) else started_at end,
                      updated_at = now()
                    where %I = $1 and ambassador_id = $2', v_tbl, v_col) using p_id, me.id, coalesce(p_checked, true), p_step;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Finishing a task or campaign also counts as starting it.
create or replace function public._progress_on_done() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'task_done' then
    insert into public.task_progress (task_id, ambassador_id, opened_at, started_at) values (new.task_id, new.ambassador_id, now(), now())
    on conflict (task_id, ambassador_id) do update set started_at = coalesce(task_progress.started_at, now()), updated_at = now();
  elsif new.status = 'done' then
    execute 'insert into public.campaign_progress (campaign_id, ambassador_id, opened_at, started_at) values ($1, $2, now(), now())
             on conflict (campaign_id, ambassador_id) do update set started_at = coalesce(campaign_progress.started_at, now()), updated_at = now()'
      using new.campaign_id, new.ambassador_id;
  end if;
  return new;
end $$;
revoke execute on function public._progress_on_done() from public;
drop trigger if exists progress_on_done on public.task_done;
create trigger progress_on_done after insert or update on public.task_done for each row execute function public._progress_on_done();
do $$ begin
  if to_regclass('public.campaign_progress') is not null then
    drop trigger if exists progress_on_done on public.campaign_people;
    create trigger progress_on_done after insert or update on public.campaign_people for each row execute function public._progress_on_done();
  end if;
end $$;

revoke execute on function public.amb_details(text) from public;
revoke execute on function public.amb_progress(text,text,uuid,text,int,boolean) from public;
grant execute on function public.amb_details(text) to anon, authenticated;
grant execute on function public.amb_progress(text,text,uuid,text,int,boolean) to anon, authenticated;

notify pgrst, 'reload schema';

select 'Detailed tasks and campaigns are ready' as result,
  (select count(*) from public.tasks) as tasks,
  case when to_regclass('public.campaign_progress') is not null then 'yes' else 'run update 5 first for campaigns' end as campaigns_ready;
