-- =====================================================================
--  BIRDBOOST  ·  update 9: commission owed and paid
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It's safe to run again.
--
--  What it does:
--   * Every sale remembers the commission it earned, using the
--     "commission per piece" in Settings at the time of the sale. If you
--     change the amount later, older sales keep what they earned.
--   * A list of commission payments, so the admin page can show what
--     each ambassador has earned, what you've paid them, and what you
--     still owe. Only admins can see or change it.
-- =====================================================================

-- Each sale's commission.
alter table public.sales add column if not exists commission numeric(10,2);

create or replace function public._sale_commission() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_rate numeric;
begin
  if new.commission is null then
    begin
      select nullif(trim(value), '')::numeric into v_rate from public.settings where key = 'commission_per_piece';
    exception when others then v_rate := null;
    end;
    if v_rate > 0 then new.commission := round(coalesce(new.quantity, 1) * v_rate, 2); end if;
  end if;
  return new;
end $$;
revoke execute on function public._sale_commission() from public;

drop trigger if exists sale_commission on public.sales;
create trigger sale_commission before insert on public.sales
  for each row execute function public._sale_commission();

-- Sales recorded before today get today's commission per piece (if you've set one).
update public.sales s set commission = round(s.quantity * r.rate, 2)
  from (select nullif(trim(value), '')::numeric as rate from public.settings where key = 'commission_per_piece') r
  where s.commission is null and r.rate > 0;

-- Payments you've made to ambassadors.
create table if not exists public.commission_payouts (
  id             uuid primary key default gen_random_uuid(),
  ambassador_id  uuid not null references public.ambassadors(id) on delete cascade,
  amount         numeric(10,2) not null check (amount > 0),
  currency       text not null default 'USD',
  paid_on        date not null default current_date,
  method         text,          -- EcoCash, cash, bank...
  note           text,
  created_at     timestamptz not null default now()
);
create index if not exists commission_payouts_amb_idx on public.commission_payouts (ambassador_id);

alter table public.commission_payouts enable row level security;
drop policy if exists admin_all on public.commission_payouts;
create policy admin_all on public.commission_payouts for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.commission_payouts from anon;
grant select, insert, update, delete on public.commission_payouts to authenticated;

notify pgrst, 'reload schema';

select 'Commission is ready' as result,
  (select count(*) from public.sales where commission is not null) as sales_with_commission,
  (select coalesce(nullif(trim(value), ''), 'not set yet') from public.settings where key = 'commission_per_piece') as commission_per_piece;
