-- SASA Multi-Store: run once in ONE Supabase project.
create extension if not exists pgcrypto;

create table if not exists public.shops (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  created_at timestamptz not null default now()
);
create table if not exists public.shop_admins (
  shop_id uuid not null references public.shops(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (shop_id,user_id)
);
create table if not exists public.settings (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  data jsonb not null default '{}'::jsonb
);
create table if not exists public.products (
  shop_id uuid not null references public.shops(id) on delete cascade,
  id text not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (shop_id,id)
);
create table if not exists public.orders (
  id text primary key default replace(gen_random_uuid()::text,'-',''),
  shop_id uuid not null references public.shops(id) on delete cascade,
  order_no bigint generated always as identity (start with 1001),
  created_at timestamptz not null default now(),
  status text not null default 'new' check (status in ('new','confirmed','shipped','done','cancelled')),
  customer jsonb not null, items jsonb not null,
  sub numeric not null, fee numeric, total numeric not null
);

create or replace function public.is_shop_admin(p_shop_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$ select exists(select 1 from public.shop_admins a where a.shop_id=p_shop_id and a.user_id=auth.uid()) $$;

alter table public.shops enable row level security;
alter table public.shop_admins enable row level security;
alter table public.settings enable row level security;
alter table public.products enable row level security;
alter table public.orders enable row level security;

revoke all on public.shops,public.shop_admins,public.settings,public.products,public.orders from anon,authenticated;
grant select on public.shops,public.settings,public.products to anon,authenticated;
grant select,insert,update,delete on public.settings,public.products,public.orders to authenticated;
grant usage on schema public to anon,authenticated;

drop policy if exists shops_public_read on public.shops;
create policy shops_public_read on public.shops for select to anon,authenticated using (true);
drop policy if exists settings_public_read on public.settings;
create policy settings_public_read on public.settings for select to anon,authenticated using (true);
drop policy if exists settings_admin_write on public.settings;
create policy settings_admin_write on public.settings for all to authenticated
using (public.is_shop_admin(shop_id)) with check (public.is_shop_admin(shop_id));
drop policy if exists products_public_read on public.products;
create policy products_public_read on public.products for select to anon,authenticated
using (coalesce(data->>'hidden','false') <> 'true' or public.is_shop_admin(shop_id));
drop policy if exists products_admin_write on public.products;
create policy products_admin_write on public.products for all to authenticated
using (public.is_shop_admin(shop_id)) with check (public.is_shop_admin(shop_id));
drop policy if exists orders_admin_all on public.orders;
create policy orders_admin_all on public.orders for all to authenticated
using (public.is_shop_admin(shop_id)) with check (public.is_shop_admin(shop_id));
-- No client can read or edit the shop_admins mapping.
revoke all on public.shop_admins from anon,authenticated;

create or replace function public.create_order(p_shop_slug text,p_items jsonb,p_customer jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  sid uuid; it jsonb; p jsonb; s jsonb; rows jsonb := '[]'::jsonb;
  q int; n int; g text := p_customer->>'gov'; v_sub numeric := 0; v_fee numeric; o public.orders;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if sid is null then raise exception 'المتجر غير موجود'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 50 then raise exception 'الحقيبة غير صالحة'; end if;
  if coalesce(length(p_customer->>'name'),0) not between 2 and 80
     or coalesce(p_customer->>'mobile','') !~ '^01[0-9]{9}$'
     or coalesce(length(p_customer->>'address'),0) not between 5 and 300
     or coalesce(length(p_customer->>'notes'),0)>500 then raise exception 'راجع بيانات التوصيل'; end if;
  if coalesce(length(g),0) not between 2 and 30 then raise exception 'اختار المحافظة'; end if;
  if (select count(*) from public.orders where shop_id=sid and customer->>'mobile'=p_customer->>'mobile' and created_at>now()-interval '1 hour')>=5 then
    raise exception 'وصلت للحد الأقصى للطلبات، تواصل مع المتجر'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    select data into p from public.products where shop_id=sid and id=it->>'id' for update;
    if p is null or p->>'soldOut'='true' or p->>'hidden'='true' then raise exception 'منتج في الحقيبة لم يعد متاحًا، حدّث الصفحة'; end if;
    q:=greatest(1,least(20,coalesce((it->>'qty')::int,1)));
    if (jsonb_array_length(coalesce(p->'sizes','[]'))>0 and not (p->'sizes') ? coalesce(it->>'size',''))
       or (jsonb_array_length(coalesce(p->'colors','[]'))>0 and not (p->'colors') ? coalesce(it->>'color','')) then raise exception 'اختار المقاس واللون من جديد'; end if;
    n:=nullif(p->>'stock','')::int;
    if n is not null then
      if n<q then raise exception 'الكمية المتاحة من المنتج غير كافية'; end if;
      update public.products set data=data||jsonb_build_object('stock',n-q,'soldOut',n=q) where shop_id=sid and id=it->>'id';
    end if;
    v_sub:=v_sub+(p->>'price')::numeric*q;
    rows:=rows||jsonb_build_array(jsonb_build_object('id',it->>'id','name',p->>'name','price',(p->>'price')::numeric,'qty',q,'size',left(coalesce(it->>'size',''),40),'color',left(coalesce(it->>'color',''),40)));
  end loop;
  select data into s from public.settings where shop_id=sid;
  v_fee:=nullif(s->>'delivery','')::numeric;
  select coalesce((select trim(split_part(l,'=',2))::numeric from regexp_split_to_table(coalesce(s->>'zones',''),E'\n') l where trim(split_part(l,'=',1))=g limit 1),v_fee) into v_fee;
  if nullif(s->>'freeOver','') is not null and v_sub >= (s->>'freeOver')::numeric then v_fee:=0; end if;
  insert into public.orders(shop_id,customer,items,sub,fee,total)
  values(sid,jsonb_build_object('name',p_customer->>'name','mobile',p_customer->>'mobile','gov',g,'address',p_customer->>'address','notes',coalesce(p_customer->>'notes','')),rows,v_sub,v_fee,v_sub+coalesce(v_fee,0))
  returning * into o;
  return jsonb_build_object('id',o.id,'no',o.order_no,'items',o.items,'sub',o.sub,'fee',o.fee,'total',o.total);
end $$;
grant execute on function public.create_order(text,jsonb,jsonb) to anon,authenticated;

-- Public image bucket; upload/delete restricted to authenticated admins in their own shop folder.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('images','images',true,3145728,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set public=true,file_size_limit=3145728,allowed_mime_types=array['image/jpeg','image/png','image/webp'];
drop policy if exists shop_images_admin_insert on storage.objects;
create policy shop_images_admin_insert on storage.objects for insert to authenticated
with check (bucket_id='images' and public.is_shop_admin((storage.foldername(name))[1]::uuid));
drop policy if exists shop_images_admin_update on storage.objects;
create policy shop_images_admin_update on storage.objects for update to authenticated
using (bucket_id='images' and public.is_shop_admin((storage.foldername(name))[1]::uuid))
with check (bucket_id='images' and public.is_shop_admin((storage.foldername(name))[1]::uuid));
drop policy if exists shop_images_admin_delete on storage.objects;
create policy shop_images_admin_delete on storage.objects for delete to authenticated
using (bucket_id='images' and public.is_shop_admin((storage.foldername(name))[1]::uuid));

-- Provision each shop and its owner manually from the dashboard.
-- 1) insert into public.shops(slug) values ('ahmed-store') returning id;
-- 2) Create the owner's Auth user in Supabase Dashboard (disable public signups).
-- 3) insert into public.shop_admins(shop_id,user_id)
--    select s.id,u.id from public.shops s,auth.users u
--    where s.slug='ahmed-store' and u.email='owner@example.com';


-- Restore inventory when an order is cancelled (and deduct again if reopened).
create or replace function public.restock_shop_order()
returns trigger language plpgsql security definer set search_path=''
as $$
declare it jsonb; delta int := (new.status='cancelled')::int - (old.status='cancelled')::int;
begin
  if delta<>0 then
    for it in select * from jsonb_array_elements(new.items) loop
      update public.products
      set data=data||jsonb_build_object(
        'stock',greatest(0,(data->>'stock')::int + delta*(it->>'qty')::int),
        'soldOut',((data->>'stock')::int + delta*(it->>'qty')::int)<=0)
      where shop_id=new.shop_id and id=it->>'id' and nullif(data->>'stock','') is not null;
    end loop;
  end if;
  return new;
end $$;
drop trigger if exists orders_restock on public.orders;
create trigger orders_restock after update of status on public.orders
for each row execute function public.restock_shop_order();
