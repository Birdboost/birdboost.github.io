-- =====================================================================
--  BIRDBOOST  ·  update 14: commission as a percentage of each sale
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It's safe to run again. Run update 9 (commission) first.
--
--  What it does:
--   * A new setting, "commission_percent": ambassadors earn that % of the
--     amount of every sale made with their store code.
--   * Each ambassador can have their own % (for example a top seller on
--     15% while everyone else is on 10%). Leave it empty and they get the
--     default % from Settings.
--   * The % replaces "commission per piece" completely. Per piece is
--     switched off and no longer used for new sales.
--   * Sales recorded under the old per-piece amount are switched to the %
--     too, once you set it.
--   * Every sale remembers the commission it earned. If you change a %
--     later, sales already recorded keep what they earned.
--   * Ambassadors see their %, what they've earned, what's been paid to
--     them and what's still coming, in their portal.
-- =====================================================================

-- Each ambassador's own % (empty = use the default from Settings).
alter table public.ambassadors add column if not exists commission_percent numeric(5,2);
do $$ begin
  alter table public.ambassadors add constraint ambassadors_commission_percent_ok
    check (commission_percent is null or (commission_percent >= 0 and commission_percent <= 100));
exception when duplicate_object then null; end $$;

insert into public.settings (key, value) values ('commission_percent', null) on conflict (key) do nothing;

-- A setting as a number (empty or not a number = null).
create or replace function public._setting_num(p_key text) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v numeric;
begin
  begin
    select nullif(trim(value), '')::numeric into v from public.settings where key = p_key;
  exception when others then v := null;
  end;
  return v;
end $$;
revoke execute on function public._setting_num(text) from public, anon, authenticated;

-- The % an ambassador earns right now (null = no % in use).
create or replace function public._amb_commission_pct(p_amb uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select case when p > 0 then p else null end from (
    select coalesce((select commission_percent from public.ambassadors where id = p_amb),
                    public._setting_num('commission_percent')) as p) x;
$$;
revoke execute on function public._amb_commission_pct(uuid) from public, anon, authenticated;

-- What one sale earns: amount x %. Nothing yet if no % is set or the
-- sale has no amount (it's filled in once both are there).
create or replace function public._commission_for(p_amb uuid, p_amount numeric, p_qty int) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v_pct numeric := public._amb_commission_pct(p_amb);
begin
  if p_amb is null or v_pct is null or p_amount is null then return null; end if;
  return round(p_amount * v_pct / 100, 2);
end $$;

-- Per piece is switched off: percentages only from now on. Sales that
-- earned a per-piece amount are worked out again as a % (as soon as you
-- set the % in Settings). This only happens once: the first time this
-- file runs while per piece still has a value.
update public.sales set commission = null
 where commission is not null
   and exists (select 1 from public.settings where key = 'commission_per_piece' and nullif(trim(value), '') is not null);
update public.settings set value = null where key = 'commission_per_piece' and value is not null;
revoke execute on function public._commission_for(uuid, numeric, int) from public, anon, authenticated;

-- Work out a sale's commission when it's recorded, and again if its amount,
-- quantity or store code is changed. The trigger is named so it runs after
-- "sales_link_ambassador", which finds the ambassador from the store code.
create or replace function public._sale_commission() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.commission is null then new.commission := public._commission_for(new.ambassador_id, new.amount, new.quantity); end if;
  elsif new.amount is distinct from old.amount or new.quantity is distinct from old.quantity
        or new.ambassador_id is distinct from old.ambassador_id then
    new.commission := public._commission_for(new.ambassador_id, new.amount, new.quantity);
  end if;
  return new;
end $$;
revoke execute on function public._sale_commission() from public, anon, authenticated;

drop trigger if exists sale_commission on public.sales;
drop trigger if exists sales_zz_commission on public.sales;
create trigger sales_zz_commission before insert or update of amount, quantity, store_code, ambassador_id on public.sales
  for each row execute function public._sale_commission();

-- Sales that haven't earned anything yet (no rate was set when they were
-- recorded) pick up the rate as soon as you set one.
create or replace function public._fill_missing_commission() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.key = 'commission_percent' then
    update public.sales s set commission = public._commission_for(s.ambassador_id, s.amount, s.quantity)
     where s.commission is null and s.ambassador_id is not null;
  end if;
  return null;
end $$;
revoke execute on function public._fill_missing_commission() from public, anon, authenticated;

create or replace function public._fill_missing_commission_amb() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.sales s set commission = public._commission_for(s.ambassador_id, s.amount, s.quantity)
   where s.commission is null and s.ambassador_id = new.id;
  return null;
end $$;
revoke execute on function public._fill_missing_commission_amb() from public, anon, authenticated;

drop trigger if exists settings_fill_commission on public.settings;
create trigger settings_fill_commission after insert or update on public.settings
  for each row execute function public._fill_missing_commission();
drop trigger if exists ambassadors_fill_commission on public.ambassadors;
create trigger ambassadors_fill_commission after update of commission_percent on public.ambassadors
  for each row execute function public._fill_missing_commission_amb();

-- Fill in any sale that has no commission yet.
update public.sales set commission = public._commission_for(ambassador_id, amount, quantity)
 where commission is null and ambassador_id is not null;

-- The ambassador portal: my %, earned, paid and still to come.
create or replace function public.amb_commission(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code); v_earned numeric; v_paid numeric;
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  select coalesce(sum(commission), 0) into v_earned from public.sales where ambassador_id = me.id;
  select coalesce(sum(amount), 0) into v_paid from public.commission_payouts where ambassador_id = me.id;
  return jsonb_build_object(
    'percent', public._amb_commission_pct(me.id),
    'earned', round(v_earned, 2),
    'paid', round(v_paid, 2),
    'owed', round(greatest(v_earned - v_paid, 0), 2),
    'currency', 'USD');
end $$;
revoke execute on function public.amb_commission(text) from public;
grant execute on function public.amb_commission(text) to anon, authenticated;

notify pgrst, 'reload schema';

select 'Percentage commission is ready' as result,
  coalesce((select nullif(trim(value), '') from public.settings where key = 'commission_percent'), 'not set yet') as default_percent,
  (select count(*) from public.ambassadors where commission_percent is not null) as ambassadors_with_their_own_percent,
  (select count(*) from public.sales where commission is not null) as sales_with_commission;
