-- =====================================================================
--  BIRDBOOST  ·  update 8: Early Birds (the customer list) and tracking links
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  It's safe to run again. Run fix-shop-orders.sql (or update 4) first.
--
--  What it does:
--   * Early Birds: anyone can join on the website with their email. They
--     get a personal welcome code (like EB7K2QF9) for a discount on their
--     first order, and a button to join the Birdboost WhatsApp Channel.
--     You see everyone who joined in the admin page under "Early Birds".
--   * Tracking: if someone arrives on an ambassador's link
--     (birdboost.github.io/?code=THEIRCODE), their sign-up and their order
--     are credited to that ambassador, even when they pay with their
--     Early Birds welcome code.
--   * Ad links: birdboost.github.io/?ad=tiktok-countdown (any name you like)
--     marks sign-ups and orders with the ad they came from.
--   * The Flock (ambassadors) is not touched. Early Birds is separate.
-- =====================================================================

-- ---------------------------------------------------------------------
-- The list
-- ---------------------------------------------------------------------
create table if not exists public.early_birds (
  id               uuid primary key default gen_random_uuid(),
  email            text not null unique,                 -- always saved in lower case
  first_name       text,
  store_code       text,                                 -- the ambassador link they arrived on, if any
  ambassador_id    uuid references public.ambassadors(id) on delete set null,
  ad               text,                                 -- the ad link they arrived on, if any
  page             text,                                 -- where on the website they joined
  welcome_code     text not null unique,
  welcome_used_at  timestamptz,
  welcome_order    text,                                 -- the order reference it was used on
  ip               text,
  created_at       timestamptz not null default now()
);
create index if not exists early_birds_amb_idx on public.early_birds (ambassador_id);

alter table public.early_birds enable row level security;
drop policy if exists admin_all on public.early_birds;
create policy admin_all on public.early_birds for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.early_birds from anon;
grant select, insert, update, delete on public.early_birds to authenticated;

-- Orders remember the ad and the Early Bird they came from.
alter table public.shop_orders add column if not exists ad           text;
alter table public.shop_orders add column if not exists welcome_code text;

insert into public.settings (key, value) values
  ('early_bird_percent', '10'),
  ('whatsapp_channel_link', null)
on conflict (key) do nothing;

-- Small helpers
create or replace function public._eb_pct() returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v numeric;
begin
  select nullif(trim(value), '')::numeric into v from public.settings where key = 'early_bird_percent';
  return v;
exception when others then return null;
end $$;

create or replace function public._ad(t text) returns text
language sql immutable as $$
  select nullif(left(lower(regexp_replace(coalesce(t, ''), '[^A-Za-z0-9_-]', '', 'g')), 60), '');
$$;

-- ---------------------------------------------------------------------
-- What the website needs to show the sign-up: the discount and the
-- WhatsApp Channel link. Nothing else from settings is shared.
-- ---------------------------------------------------------------------
create or replace function public.early_birds_info() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'percent', public._eb_pct(),
    'channel', (select nullif(trim(value), '') from public.settings where key = 'whatsapp_channel_link'));
$$;

-- ---------------------------------------------------------------------
-- Joining Early Birds from the website
-- ---------------------------------------------------------------------
create or replace function public.early_bird_join(
  p_email text, p_name text default null, p_code text default null, p_ad text default null, p_page text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ip text := public._client_ip();
  v_email text := lower(trim(coalesce(p_email, '')));
  e public.early_birds; a public.ambassadors; v_code text; v_wc text;
begin
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' or length(v_email) > 160 then
    return jsonb_build_object('error', 'bad_email');
  end if;

  -- Already on the list: give them their own code back.
  select * into e from public.early_birds where email = v_email;
  if found then
    return jsonb_build_object('ok', true, 'again', true, 'code', case when e.welcome_used_at is null then e.welcome_code end,
                              'used', e.welcome_used_at is not null, 'percent', public._eb_pct());
  end if;

  -- a simple brake on spam: 20 sign-ups an hour from one connection
  if (select count(*) from public.early_birds where ip = v_ip and created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;

  v_code := nullif(public._clean_code(p_code), '');
  if v_code is not null then
    select * into a from public.ambassadors where store_code = v_code and is_active;
    if not found then v_code := null; end if;
  end if;

  loop
    v_wc := 'EB' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from public.early_birds where welcome_code = v_wc)
          and not exists (select 1 from public.ambassadors where store_code = v_wc);
  end loop;

  insert into public.early_birds (email, first_name, store_code, ambassador_id, ad, page, welcome_code, ip)
  values (v_email, nullif(left(trim(p_name), 60), ''), v_code, a.id, public._ad(p_ad),
          nullif(left(trim(p_page), 60), ''), v_wc, v_ip)
  on conflict (email) do nothing;
  if not found then  -- joined twice at the same moment
    select * into e from public.early_birds where email = v_email;
    return jsonb_build_object('ok', true, 'again', true, 'code', e.welcome_code, 'percent', public._eb_pct());
  end if;

  return jsonb_build_object('ok', true, 'code', v_wc, 'percent', public._eb_pct(),
                            'name', case when a.id is not null then split_part(a.full_name, ' ', 1) end);
end $$;

-- ---------------------------------------------------------------------
-- Checking a code in the shop: an ambassador's code, or an Early Birds
-- welcome code (one use each).
-- ---------------------------------------------------------------------
create or replace function public.shop_check_code(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a public.ambassadors; e public.early_birds; pct numeric; c text := public._clean_code(p_code);
begin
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

-- ---------------------------------------------------------------------
-- Saving a customer's order (same as before, plus the ad and Early Birds
-- welcome codes). An order with a welcome code is credited to the
-- ambassador who brought that Early Bird in.
-- ---------------------------------------------------------------------
drop function if exists public.shop_order(text,text,text,text,text,text,text,jsonb);
drop function if exists public.shop_order(text,text,text,text,text,text,text,jsonb,text);
create or replace function public.shop_order(
  p_name text, p_phone text, p_email text, p_city text, p_delivery text,
  p_note text, p_code text, p_items jsonb, p_address text default null, p_ad text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ip text := public._client_ip();
  it jsonb; p public.products; q int; lines jsonb := '[]'::jsonb;
  v_sub numeric := 0; v_priced boolean := true; v_cur text := null; v_price numeric;
  a public.ambassadors; e public.early_birds; v_pct numeric; v_ref text; v_code text; v_wc text;
begin
  if coalesce(trim(p_name), '') = '' or coalesce(trim(p_phone), '') = '' then
    return jsonb_build_object('error', 'missing_details');
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 20 then
    return jsonb_build_object('error', 'bad_items');
  end if;
  -- a simple brake on spam: 15 orders an hour from one connection
  if (select count(*) from public.shop_orders where ip = v_ip and created_at > now() - interval '1 hour') >= 15 then
    return jsonb_build_object('error', 'too_many_orders');
  end if;

  for it in select * from jsonb_array_elements(p_items) loop
    q := greatest(1, least(coalesce((it->>'qty')::int, 1), 10));
    if coalesce(it->>'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select * into p from public.products where id = (it->>'product_id')::uuid and in_shop;
      if not found then return jsonb_build_object('error', 'not_in_shop'); end if;
      if p.price is null then v_priced := false; else v_sub := v_sub + p.price * q; end if;
      v_cur := coalesce(v_cur, p.currency);
      lines := lines || jsonb_build_object('product_id', p.id, 'name', p.name, 'color', p.color,
                                           'size', nullif(left(trim(it->>'size'), 10), ''), 'qty', q, 'price', p.price);
    else
      -- a piece from the website's built-in list
      if coalesce(trim(it->>'name'), '') = '' then return jsonb_build_object('error', 'bad_items'); end if;
      begin v_price := (it->>'price')::numeric; exception when others then v_price := null; end;
      if v_price is not null and (v_price < 0 or v_price > 10000) then v_price := null; end if;
      if v_price is null then v_priced := false; else v_sub := v_sub + v_price * q; end if;
      v_cur := coalesce(v_cur, nullif(left(upper(trim(it->>'currency')), 3), ''));
      lines := lines || jsonb_build_object('item', left(trim(it->>'item'), 60), 'name', left(trim(it->>'name'), 80),
                                           'color', nullif(left(trim(it->>'color'), 40), ''),
                                           'size', nullif(left(trim(it->>'size'), 10), ''), 'qty', q, 'price', v_price,
                                           'source', 'website');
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
      -- an Early Birds welcome code: the discount once, and the credit goes
      -- to the ambassador who brought this Early Bird in (if any)
      -- (a code that was already used still credits the ambassador, without the discount)
      select * into e from public.early_birds where welcome_code = v_code for update;
      if found then
        if e.welcome_used_at is null then v_wc := v_code; v_pct := public._eb_pct(); end if;
        v_code := null;
        if e.ambassador_id is not null then
          select * into a from public.ambassadors where id = e.ambassador_id;
          if found then v_code := a.store_code; end if;
        end if;
      end if;
    end if;
  end if;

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

-- ---------------------------------------------------------------------
-- For the ambassador dashboard: orders and Early Birds from your link.
-- ---------------------------------------------------------------------
create or replace function public.amb_flock(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.ambassadors := public._amb(p_code);
begin
  if me.id is null then return jsonb_build_object('error', me.full_name); end if;
  return jsonb_build_object(
    'orders', (select count(*) from public.shop_orders where ambassador_id = me.id and status <> 'cancelled'),
    'order_pieces', (select coalesce(sum((i->>'qty')::int), 0) from public.shop_orders o, jsonb_array_elements(o.items) i
                      where o.ambassador_id = me.id and o.status <> 'cancelled'),
    'early_birds', (select count(*) from public.early_birds where ambassador_id = me.id));
end $$;

-- Who may call what
revoke execute on function public.early_birds_info() from public;
revoke execute on function public.early_bird_join(text,text,text,text,text) from public;
revoke execute on function public.shop_check_code(text) from public;
revoke execute on function public.shop_order(text,text,text,text,text,text,text,jsonb,text,text) from public;
revoke execute on function public.amb_flock(text) from public;
revoke execute on function public._eb_pct() from public;
grant execute on function public.early_birds_info() to anon, authenticated;
grant execute on function public.early_bird_join(text,text,text,text,text) to anon, authenticated;
grant execute on function public.shop_check_code(text) to anon, authenticated;
grant execute on function public.shop_order(text,text,text,text,text,text,text,jsonb,text,text) to anon, authenticated;
grant execute on function public.amb_flock(text) to anon, authenticated;
grant execute on function public._ad(text) to anon, authenticated;

-- Ask the website's database connection to notice the new functions now.
notify pgrst, 'reload schema';

select 'Early Birds is ready' as result;
