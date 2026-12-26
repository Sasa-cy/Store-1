-- للمشاريع الجديدة فقط. لا تشغّله على قاعدة شغالة.
set check_function_bodies = off;

create extension if not exists pg_cron;

create extension if not exists pg_net;

create table if not exists public.orders (id text not null default replace((gen_random_uuid())::text, '-'::text, ''::text), shop_id uuid not null, order_no bigint generated always as identity not null, created_at timestamp with time zone not null default now(), status text not null default 'new'::text, customer jsonb not null, items jsonb not null, sub numeric not null, fee numeric, total numeric not null, stock_held boolean not null default false, client_ip text, discount numeric not null default 0, coupon text);

create table if not exists public.products (shop_id uuid not null, id text not null, data jsonb not null, created_at timestamp with time zone not null default now());

create table if not exists public.reviews (id uuid not null default gen_random_uuid(), shop_id uuid not null, product_id text not null, order_id text, name text not null, stars integer not null, comment text not null default ''::text, created_at timestamp with time zone not null default now());

create table if not exists public.settings (shop_id uuid not null, data jsonb not null default '{}'::jsonb);

create table if not exists public.shop_admins (shop_id uuid not null, user_id uuid not null);

create table if not exists public.shop_private (shop_id uuid not null, notify_phone text not null default ''::text, notify_key text not null default ''::text, coupons text not null default ''::text);

create table if not exists public.shops (id uuid not null default gen_random_uuid(), slug text not null, created_at timestamp with time zone not null default now());

alter table orders add constraint orders_pkey PRIMARY KEY (id);

alter table orders add constraint orders_status_check CHECK ((status = ANY (ARRAY['new'::text, 'confirmed'::text, 'shipped'::text, 'done'::text, 'cancelled'::text])));

alter table products add constraint products_pkey PRIMARY KEY (shop_id, id);

alter table reviews add constraint reviews_order_id_product_id_key UNIQUE (order_id, product_id);

alter table reviews add constraint reviews_pkey PRIMARY KEY (id);

alter table reviews add constraint reviews_stars_check CHECK (((stars >= 1) AND (stars <= 5)));

alter table settings add constraint settings_pkey PRIMARY KEY (shop_id);

alter table shop_admins add constraint shop_admins_pkey PRIMARY KEY (shop_id, user_id);

alter table shop_private add constraint shop_private_pkey PRIMARY KEY (shop_id);

alter table shops add constraint shops_pkey PRIMARY KEY (id);

alter table shops add constraint shops_slug_check CHECK ((slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'::text));

alter table shops add constraint shops_slug_key UNIQUE (slug);

alter table orders add constraint orders_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

alter table products add constraint products_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

alter table reviews add constraint reviews_order_id_fkey FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL;

alter table reviews add constraint reviews_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

alter table settings add constraint settings_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

alter table shop_admins add constraint shop_admins_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

alter table shop_admins add constraint shop_admins_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

alter table shop_private add constraint shop_private_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION public.add_review(p_shop_slug text, p_product text, p_no bigint, p_mobile text, p_stars integer, p_comment text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o public.orders;
begin
  select x.* into o from public.orders x join public.shops s on s.id=x.shop_id
  where s.slug=p_shop_slug and x.order_no=p_no and x.customer->>'mobile'=p_mobile and x.status='done'
    and exists(select 1 from jsonb_array_elements(x.items) i where i->>'id'=p_product);
  if o.id is null then raise exception 'التقييم متاح بعد ما تستلم طلب فيه المنتج ده'; end if;
  if p_stars is null or p_stars not between 1 and 5 or length(coalesce(p_comment,''))>300 then raise exception 'راجع التقييم'; end if;
  insert into public.reviews(shop_id,product_id,order_id,name,stars,comment)
  values(o.shop_id,p_product,o.id,o.customer->>'name',p_stars,coalesce(p_comment,''))
  on conflict(order_id,product_id) do update set stars=excluded.stars, comment=excluded.comment;
  return true;
end $function$
;

CREATE OR REPLACE FUNCTION public.check_coupon(p_shop_slug text, p_code text)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select public.coupon_percent(id,p_code) from public.shops where slug=p_shop_slug $function$
;

CREATE OR REPLACE FUNCTION public.coupon_percent(p_shop uuid, p_code text)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select trim(split_part(l,'=',2))::int from public.shop_private s, regexp_split_to_table(s.coupons,E'\n') l
  where s.shop_id=p_shop and upper(trim(split_part(l,'=',1)))=upper(trim(p_code)) and trim(split_part(l,'=',2)) ~ '^([1-9]|[1-8][0-9]|90)$' limit 1
$function$
;

CREATE OR REPLACE FUNCTION public.create_order(p_shop_slug text, p_items jsonb, p_customer jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sid uuid; it jsonb; p jsonb; s jsonb; h json; ip text; rows jsonb := '[]'::jsonb;
  q int; used int; wanted jsonb := '{}'::jsonb; n int; g text := p_customer->>'gov';
  mob text := p_customer->>'mobile'; pay text := p_customer->>'payment'; pay_from text := coalesce(p_customer->>'payFrom','');
  has_dep boolean; v_dep numeric := 0; has_vf boolean; has_card boolean; has_tr boolean; v_sub numeric := 0; v_fee numeric; o public.orders;
  code text := upper(trim(coalesce(p_customer->>'coupon',''))); pct int; v_disc numeric := 0;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if sid is null then raise exception 'المتجر غير موجود'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 20 then raise exception 'الحقيبة غير صالحة'; end if;
  if coalesce(length(p_customer->>'name'),0) not between 2 and 80
     or coalesce(mob,'') !~ '^01[0125][0-9]{8}$'
     or coalesce(length(p_customer->>'address'),0) not between 5 and 300
     or coalesce(length(p_customer->>'notes'),0)>500 then raise exception 'راجع بيانات التوصيل'; end if;
  if coalesce(length(g),0) not between 2 and 30 then raise exception 'اختار المحافظة'; end if;

  select data into s from public.settings where shop_id=sid;
  has_vf := coalesce(s->>'vodafoneCash','') <> '';
  has_card := coalesce(s->>'cardLink','') like 'https://%';
  has_tr := coalesce(s->>'transferInfo','') <> '';
  has_dep := (has_vf or has_tr) and coalesce(s->>'deposit','') <> '';
  if not coalesce((pay='vodafone' and has_vf) or (pay='card' and has_card) or (pay='transfer' and has_tr) or (pay='deposit' and has_dep) or (pay='cod' and (coalesce(s->>'cod','')='on' or (not has_vf and not has_card and not has_tr))),false) then
    raise exception 'اختار طريقة الدفع (حدّث الصفحة)'; end if;
  if pay='vodafone' and pay_from !~ '^01[0125][0-9]{8}$' then raise exception 'اكتب رقم فودافون كاش اللي هتحوّل منه'; end if;

  -- حماية من الطلبات الوهمية
  perform pg_advisory_xact_lock(hashtext(sid::text));
  h := nullif(current_setting('request.headers',true),'')::json;
  ip := coalesce(h->>'cf-connecting-ip', trim(split_part(h->>'x-forwarded-for',',',1)));
  if (select count(*) from public.orders where shop_id=sid and customer->>'mobile'=mob and status='new')>=2 then
    raise exception 'عندك طلبين لسه متأكدوش، تواصل مع المتجر'; end if;
  if ip <> '' and (select count(*) from public.orders where shop_id=sid and client_ip=ip and created_at>now()-interval '1 hour')>=10 then
    raise exception 'طلبات كتير من نفس الجهاز، جرّب بعد ساعة'; end if;
  if (select count(*) from public.orders where shop_id=sid and created_at>now()-interval '1 hour')>=60 then
    raise exception 'المتجر عليه ضغط، تواصل معاه على واتساب'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    select data into p from public.products where shop_id=sid and id=it->>'id';
    if p is null or p->>'soldOut'='true' or p->>'hidden'='true' then raise exception 'منتج في الحقيبة لم يعد متاحًا، حدّث الصفحة'; end if;
    q:=greatest(1,least(10,coalesce((it->>'qty')::int,1)));
    used:=coalesce((wanted->>(it->>'id'))::int,0)+q;
    if used>10 then raise exception 'أقصى كمية للمنتج الواحد ١٠'; end if;
    wanted:=wanted||jsonb_build_object(it->>'id',used);
    if (jsonb_array_length(coalesce(p->'sizes','[]'))>0 and not (p->'sizes') ? coalesce(it->>'size',''))
       or (jsonb_array_length(coalesce(p->'colors','[]'))>0 and not (p->'colors') ? coalesce(it->>'color','')) then raise exception 'اختار المقاس واللون من جديد'; end if;
    n:=nullif(p->>'stock','')::int;
    if n is not null and n<used then raise exception 'الكمية المتاحة من المنتج غير كافية'; end if;
    v_sub:=v_sub+(p->>'price')::numeric*q;
    rows:=rows||jsonb_build_array(jsonb_build_object('id',it->>'id','name',p->>'name','price',(p->>'price')::numeric,'qty',q,'size',left(coalesce(it->>'size',''),40),'color',left(coalesce(it->>'color',''),40)));
  end loop;
  v_fee:=nullif(s->>'delivery','')::numeric;
  select coalesce((select trim(split_part(l,'=',2))::numeric from regexp_split_to_table(coalesce(s->>'zones',''),E'\n') l where trim(split_part(l,'=',1))=g limit 1),v_fee) into v_fee;
  if nullif(s->>'freeOver','') is not null and v_sub >= (s->>'freeOver')::numeric then v_fee:=0; end if;
  if code<>'' then
    pct := public.coupon_percent(sid,code);
    if pct is null then raise exception 'كود الخصم غير صحيح، امسحه أو صححه'; end if;
    v_disc := round(v_sub*pct/100.0);
  end if;
  if pay='deposit' then v_dep := ceil((v_sub-v_disc+coalesce(v_fee,0))/2); end if;
  insert into public.orders(shop_id,customer,items,sub,fee,total,client_ip,discount,coupon,stock_held)
  values(sid,jsonb_build_object('name',p_customer->>'name','mobile',mob,'gov',g,'address',p_customer->>'address','notes',coalesce(p_customer->>'notes',''),'payment',pay,'deposit',v_dep,'payFrom',case when pay='vodafone' then pay_from else '' end),rows,v_sub,v_fee,v_sub-v_disc+coalesce(v_fee,0),ip,v_disc,nullif(code,''),pay in ('vodafone','transfer','card','deposit'))
  returning * into o;
  -- الدفع المقدم بيحجز المخزون من ساعة الطلب
  if o.stock_held then perform public.move_stock(sid,o.items,-1); end if;
  return jsonb_build_object('id',o.id,'no',o.order_no,'items',o.items,'sub',o.sub,'fee',o.fee,'total',o.total,'discount',o.discount,'deposit',v_dep);
end $function$
;

CREATE OR REPLACE FUNCTION public.is_shop_admin(p_shop_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select exists(select 1 from public.shop_admins a where a.shop_id=p_shop_id and a.user_id=auth.uid()) $function$
;

CREATE OR REPLACE FUNCTION public.move_stock(p_shop uuid, p_items jsonb, p_sign integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record; have int;
begin
  for r in select x->>'id' as id, max(x->>'name') as name, sum((x->>'qty')::int)::int as qty from jsonb_array_elements(p_items) x group by 1 loop
    select nullif(data->>'stock','')::int into have from public.products where shop_id=p_shop and id=r.id for update;
    if have is null then continue; end if;
    if p_sign<0 and have<r.qty then raise exception 'الكمية المتاحة من % مش كفاية',r.name; end if;
    update public.products set data=data||jsonb_build_object('stock',have+p_sign*r.qty,'soldOut',case when have+p_sign*r.qty<=0 then true when have<=0 then false else coalesce((data->>'soldOut')::boolean,false) end) where shop_id=p_shop and id=r.id;
  end loop;
end $function$
;

CREATE OR REPLACE FUNCTION public.notify_new_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  begin
    perform public.send_notify(new.shop_id, format(E'طلب جديد #%s\nالاسم: %s\nالموبايل: %s\nالإجمالي: %s ج.م', new.order_no, new.customer->>'name', new.customer->>'mobile', new.total));
  exception when others then raise warning 'notify failed: %', sqlerrm;
  end;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.product_reviews(p_shop_slug text, p_product text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('count',count(*),'avg',coalesce(round(avg(r.stars),1),0),
    'list',coalesce((select jsonb_agg(t) from (select split_part(x.name,' ',1) as name,x.stars,x.comment from public.reviews x join public.shops y on y.id=x.shop_id
      where y.slug=p_shop_slug and x.product_id=p_product order by x.created_at desc limit 10) t),'[]'))
  from public.reviews r join public.shops s on s.id=r.shop_id where s.slug=p_shop_slug and r.product_id=p_product
$function$
;

CREATE OR REPLACE FUNCTION public.release_expired_holds()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record;
begin
  for r in select o.id,o.shop_id,o.items from public.orders o
    where o.status='new' and o.stock_held and o.created_at<now()-interval '24 hours'
      and o.customer->>'payment' in ('vodafone','transfer','card','deposit')
    for update of o skip locked
  loop
    -- لو طلب في متجر فيه بيانات بايظة، ميوقفش باقي المتاجر
    begin
      perform public.move_stock(r.shop_id,r.items,1);
      update public.orders set stock_held=false where id=r.id;
    exception when others then raise warning 'release failed for %: %', r.id, sqlerrm;
    end;
  end loop;
end $function$
;

CREATE OR REPLACE FUNCTION public.restock_shop_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_op='DELETE' then
    if old.stock_held and old.status in ('new','confirmed') then perform public.move_stock(old.shop_id,old.items,1); end if;
    return old;
  end if;
  if new.status in ('confirmed','shipped','done') and not old.stock_held then
    perform public.move_stock(new.shop_id,new.items,-1); new.stock_held:=true;
  elsif new.status='cancelled' and old.stock_held then
    perform public.move_stock(new.shop_id,new.items,1); new.stock_held:=false;
  end if;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.rls_auto_enable()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
          RAISE;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sales_report(p_shop_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare today timestamp := date_trunc('day', now() at time zone 'Africa/Cairo'); r jsonb;
begin
  if not public.is_shop_admin(p_shop_id) then raise exception 'مفيش صلاحية'; end if;
  with o as (select total - coalesce(fee,0) as total, items, created_at at time zone 'Africa/Cairo' as at from public.orders where shop_id=p_shop_id and status in ('confirmed','shipped','done'))
  select jsonb_build_object(
    'periods', (select jsonb_agg(jsonb_build_object('name',p.name,'count',(select count(*) from o where at>=p.since),'total',(select coalesce(sum(total),0) from o where at>=p.since)) order by p.i)
      from (values (1,'النهارده',today),(2,'آخر ٧ أيام',today-interval '6 days'),(3,'الشهر ده',date_trunc('month',today)),(4,'كل الوقت',timestamp '2000-01-01')) p(i,name,since)),
    'top', (select coalesce(jsonb_agg(t),'[]') from (select x->>'name' as name, sum((x->>'qty')::int) as qty from o, jsonb_array_elements(o.items) x group by 1 order by 2 desc limit 5) t)
  ) into r;
  return r;
end $function$
;

CREATE OR REPLACE FUNCTION public.send_notify(p_shop uuid, p_text text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v record; ph text;
begin
  select * into v from public.shop_private where shop_id=p_shop;
  if not found or v.notify_phone='' or v.notify_key='' then return false; end if;
  ph := case when v.notify_phone ~ '^01' then '+2'||v.notify_phone else '+'||ltrim(v.notify_phone,'+') end;
  perform net.http_get(url:='https://api.callmebot.com/whatsapp.php', params:=jsonb_build_object('phone',ph,'text',p_text,'apikey',v.notify_key));
  return true;
end $function$
;

CREATE OR REPLACE FUNCTION public.test_notify(p_shop_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_shop_admin(p_shop_id) then raise exception 'مفيش صلاحية'; end if;
  return public.send_notify(p_shop_id,'رسالة تجربة: الإشعارات شغالة');
end $function$
;

CREATE OR REPLACE FUNCTION public.track_order(p_shop_slug text, p_no bigint, p_mobile text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('no',o.order_no,'status',o.status,'total',o.total,'createdAt',o.created_at)
  from public.orders o join public.shops s on s.id=o.shop_id
  where s.slug=p_shop_slug and o.order_no=p_no and o.customer->>'mobile'=p_mobile
$function$
;

CREATE TRIGGER orders_notify AFTER INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION notify_new_order();

CREATE TRIGGER orders_restock BEFORE DELETE OR UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION restock_shop_order();

alter table public.orders enable row level security;

alter table public.products enable row level security;

alter table public.reviews enable row level security;

alter table public.settings enable row level security;

alter table public.shop_admins enable row level security;

alter table public.shop_private enable row level security;

alter table public.shops enable row level security;

create policy orders_admin_all on public.orders as PERMISSIVE for ALL to authenticated using (is_shop_admin(shop_id)) with check (is_shop_admin(shop_id));

create policy products_admin_write on public.products as PERMISSIVE for ALL to authenticated using (is_shop_admin(shop_id)) with check (is_shop_admin(shop_id));

create policy products_public_read on public.products as PERMISSIVE for SELECT to anon, authenticated using (((COALESCE((data ->> 'hidden'::text), 'false'::text) <> 'true'::text) OR is_shop_admin(shop_id)));

create policy reviews_admin on public.reviews as PERMISSIVE for ALL to authenticated using (is_shop_admin(shop_id)) with check (is_shop_admin(shop_id));

create policy settings_admin_write on public.settings as PERMISSIVE for ALL to authenticated using (is_shop_admin(shop_id)) with check (is_shop_admin(shop_id));

create policy settings_public_read on public.settings as PERMISSIVE for SELECT to anon, authenticated using (true);

create policy shop_images_admin_delete on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'images'::text) AND is_shop_admin(((storage.foldername(name))[1])::uuid)));

create policy shop_images_admin_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'images'::text) AND is_shop_admin(((storage.foldername(name))[1])::uuid)));

create policy shop_images_admin_select on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'images'::text) AND is_shop_admin(((storage.foldername(name))[1])::uuid)));

create policy shop_images_admin_update on storage.objects as PERMISSIVE for UPDATE to authenticated using (((bucket_id = 'images'::text) AND is_shop_admin(((storage.foldername(name))[1])::uuid))) with check (((bucket_id = 'images'::text) AND is_shop_admin(((storage.foldername(name))[1])::uuid)));

create policy shop_private_admin on public.shop_private as PERMISSIVE for ALL to authenticated using (is_shop_admin(shop_id)) with check (is_shop_admin(shop_id));

create policy shops_public_read on public.shops as PERMISSIVE for SELECT to anon, authenticated using (true);

revoke all on all tables in schema public from anon, authenticated;

grant DELETE on public.orders to authenticated;

grant DELETE on public.products to authenticated;

grant DELETE on public.reviews to authenticated;

grant DELETE on public.settings to authenticated;

grant INSERT on public.orders to authenticated;

grant INSERT on public.products to authenticated;

grant INSERT on public.settings to authenticated;

grant INSERT on public.shop_private to authenticated;

grant SELECT on public.orders to authenticated;

grant SELECT on public.products to anon;

grant SELECT on public.products to authenticated;

grant SELECT on public.reviews to authenticated;

grant SELECT on public.settings to anon;

grant SELECT on public.settings to authenticated;

grant SELECT on public.shop_private to authenticated;

grant SELECT on public.shops to anon;

grant SELECT on public.shops to authenticated;

grant UPDATE on public.orders to authenticated;

grant UPDATE on public.products to authenticated;

grant UPDATE on public.settings to authenticated;

grant UPDATE on public.shop_private to authenticated;

revoke all on function add_review(text,text,bigint,text,integer,text) from public, anon, authenticated;

revoke all on function check_coupon(text,text) from public, anon, authenticated;

revoke all on function coupon_percent(uuid,text) from public, anon, authenticated;

revoke all on function create_order(text,jsonb,jsonb) from public, anon, authenticated;

revoke all on function is_shop_admin(uuid) from public, anon, authenticated;

revoke all on function move_stock(uuid,jsonb,integer) from public, anon, authenticated;

revoke all on function notify_new_order() from public, anon, authenticated;

revoke all on function product_reviews(text,text) from public, anon, authenticated;

revoke all on function release_expired_holds() from public, anon, authenticated;

revoke all on function restock_shop_order() from public, anon, authenticated;

revoke all on function rls_auto_enable() from public, anon, authenticated;

revoke all on function sales_report(uuid) from public, anon, authenticated;

revoke all on function send_notify(uuid,text) from public, anon, authenticated;

revoke all on function test_notify(uuid) from public, anon, authenticated;

revoke all on function track_order(text,bigint,text) from public, anon, authenticated;

grant execute on function add_review(text,text,bigint,text,integer,text) to anon;

grant execute on function add_review(text,text,bigint,text,integer,text) to authenticated;

grant execute on function check_coupon(text,text) to anon;

grant execute on function check_coupon(text,text) to authenticated;

grant execute on function create_order(text,jsonb,jsonb) to anon;

grant execute on function create_order(text,jsonb,jsonb) to authenticated;

grant execute on function is_shop_admin(uuid) to anon;

grant execute on function is_shop_admin(uuid) to authenticated;

grant execute on function notify_new_order() to anon;

grant execute on function notify_new_order() to authenticated;

grant execute on function product_reviews(text,text) to anon;

grant execute on function product_reviews(text,text) to authenticated;

grant execute on function restock_shop_order() to anon;

grant execute on function restock_shop_order() to authenticated;

grant execute on function rls_auto_enable() to anon;

grant execute on function rls_auto_enable() to authenticated;

grant execute on function sales_report(uuid) to authenticated;

grant execute on function test_notify(uuid) to authenticated;

grant execute on function track_order(text,bigint,text) to anon;

grant execute on function track_order(text,bigint,text) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('images','images',true,5242880,array['image/jpeg','image/png'])
on conflict (id) do update set file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types;

select cron.schedule('release-stock-holds','*/15 * * * *','select public.release_expired_holds()');


-- =====================================================================
-- الملف رقم 2 (الجديد): شغّله بعد 1-supabase.sql
-- بيضيف: الاشتراك/البيع النهائي، كمية لكل مقاس ولون، صور WebP.
-- مش بيمسح أي بيانات، ولو شغلته أكتر من مرة مفيش مشكلة.
-- =====================================================================
begin;

-- ---------- الاشتراكات (انت بس اللي تتحكم فيها من SQL Editor) ----------
create table if not exists public.shop_subscription (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  expires_on date            -- آخر يوم شغال. فاضي = بيع نهائي (على طول)
);
alter table public.shop_subscription enable row level security;
revoke all on public.shop_subscription from anon, authenticated;

create or replace function public.shop_active(p_shop uuid) returns boolean
language sql stable security definer set search_path to '' as $$
  select not exists(select 1 from public.shop_subscription s where s.shop_id=p_shop and s.expires_on < (now() at time zone 'Africa/Cairo')::date)
$$;

-- الزبون يعرف بس المتجر شغال ولا لأ، وصاحب المتجر يشوف تاريخ الانتهاء
create or replace function public.shop_status(p_shop_slug text) returns jsonb
language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('active',public.shop_active(s.id))
    || case when public.is_shop_admin(s.id) then jsonb_build_object('expiresOn',b.expires_on,'daysLeft',b.expires_on-(now() at time zone 'Africa/Cairo')::date) else '{}'::jsonb end
  from public.shops s left join public.shop_subscription b on b.shop_id=s.id where s.slug=p_shop_slug
$$;

create or replace function public.shop_id_of(p_slug text) returns uuid
language plpgsql stable set search_path to '' as $$
declare sid uuid;
begin
  select id into sid from public.shops where slug=p_slug;
  if sid is null then raise exception 'مفيش متجر بالاسم ده: %', p_slug; end if;
  return sid;
end $$;

-- إنشاء متجر جديد بسطر واحد (بعد ما تضيف المستخدم من Authentication)
create or replace function public.create_shop(p_slug text, p_email text) returns text
language plpgsql set search_path to '' as $$
declare sid uuid; uid uuid;
begin
  select id into uid from auth.users where lower(email)=lower(p_email);
  if uid is null then raise exception 'ضيف المستخدم % من Authentication الأول', p_email; end if;
  insert into public.shops(slug) values(p_slug) on conflict(slug) do nothing;
  sid:=public.shop_id_of(p_slug);
  insert into public.shop_admins(shop_id,user_id) values(sid,uid) on conflict do nothing;
  insert into public.settings(shop_id,data) values(sid,'{}') on conflict do nothing;
  return 'تم: ' || p_slug;
end $$;

-- اشتراك أو تجديد بعدد شهور (التجديد بدري بيتضاف على المدة الباقية)
create or replace function public.renew_shop(p_slug text, p_months int) returns text
language plpgsql set search_path to '' as $$
declare sid uuid:=public.shop_id_of(p_slug); today date:=(now() at time zone 'Africa/Cairo')::date; d date;
begin
  if p_months is null or p_months<1 then raise exception 'عدد الشهور لازم ١ أو أكتر'; end if;
  select greatest(coalesce(expires_on,today),today) into d from public.shop_subscription where shop_id=sid;
  d:=(coalesce(d,today) + make_interval(months=>p_months))::date;
  insert into public.shop_subscription values(sid,d) on conflict(shop_id) do update set expires_on=excluded.expires_on;
  return p_slug || ' شغال لحد ' || d;
end $$;

-- بيع نهائي: المتجر مايقفش أبدًا
create or replace function public.sell_shop(p_slug text) returns text
language plpgsql set search_path to '' as $$
begin
  insert into public.shop_subscription values(public.shop_id_of(p_slug),null) on conflict(shop_id) do update set expires_on=null;
  return p_slug || ' بيع نهائي';
end $$;

-- إيقاف فوري
create or replace function public.stop_shop(p_slug text) returns text
language plpgsql set search_path to '' as $$
begin
  insert into public.shop_subscription values(public.shop_id_of(p_slug),(now() at time zone 'Africa/Cairo')::date-1)
  on conflict(shop_id) do update set expires_on=excluded.expires_on;
  return p_slug || ' متوقف';
end $$;

revoke all on function public.shop_active(uuid), public.shop_status(text), public.shop_id_of(text), public.create_shop(text,text),
  public.renew_shop(text,int), public.sell_shop(text), public.stop_shop(text) from public, anon, authenticated;
grant execute on function public.shop_active(uuid), public.shop_status(text) to anon, authenticated;

-- ---------- لما الاشتراك يخلص: مفيش عرض منتجات ولا تعديل ولا طلبات جديدة ----------
drop policy if exists products_active_read on public.products;
create policy products_active_read on public.products as restrictive for select to anon, authenticated using (public.shop_active(shop_id) or public.is_shop_admin(shop_id));
drop policy if exists products_active_insert on public.products;
create policy products_active_insert on public.products as restrictive for insert to authenticated with check (public.shop_active(shop_id));
drop policy if exists products_active_update on public.products;
create policy products_active_update on public.products as restrictive for update to authenticated using (public.shop_active(shop_id));
drop policy if exists products_active_delete on public.products;
create policy products_active_delete on public.products as restrictive for delete to authenticated using (public.shop_active(shop_id));
drop policy if exists settings_active_insert on public.settings;
create policy settings_active_insert on public.settings as restrictive for insert to authenticated with check (public.shop_active(shop_id));
drop policy if exists settings_active_update on public.settings;
create policy settings_active_update on public.settings as restrictive for update to authenticated using (public.shop_active(shop_id));
drop policy if exists settings_active_delete on public.settings;
create policy settings_active_delete on public.settings as restrictive for delete to authenticated using (public.shop_active(shop_id));
drop policy if exists shop_private_active_insert on public.shop_private;
create policy shop_private_active_insert on public.shop_private as restrictive for insert to authenticated with check (public.shop_active(shop_id));
drop policy if exists shop_private_active_update on public.shop_private;
create policy shop_private_active_update on public.shop_private as restrictive for update to authenticated using (public.shop_active(shop_id));
drop policy if exists shop_private_active_delete on public.shop_private;
create policy shop_private_active_delete on public.shop_private as restrictive for delete to authenticated using (public.shop_active(shop_id));
drop policy if exists shop_images_active_insert on storage.objects;
create policy shop_images_active_insert on storage.objects as restrictive for insert to authenticated
  with check (case when bucket_id='images' then public.shop_active(((storage.foldername(name))[1])::uuid) else true end);

-- ---------- كمية لكل مقاس ولون ----------
CREATE OR REPLACE FUNCTION public.move_stock(p_shop uuid, p_items jsonb, p_sign integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record; d jsonb; v jsonb; have int; total int; vk text;
begin
  for r in select x->>'id' as id, coalesce(x->>'size','') as size, coalesce(x->>'color','') as color, max(x->>'name') as name, sum((x->>'qty')::int)::int as qty
           from jsonb_array_elements(p_items) x group by 1,2,3 order by 1,2,3 loop
    select data into d from public.products where shop_id=p_shop and id=r.id for update;
    if d is null then continue; end if;
    v:=d->'variants';
    if jsonb_typeof(v)='object' and v<>'{}'::jsonb then
      vk:=r.size||'|'||r.color;
      have:=(v->>vk)::int;
      if p_sign<0 and coalesce(have,0)<r.qty then raise exception 'الكمية المتاحة من % (%) مش كفاية',r.name,trim(both ' -' from r.size||' - '||r.color); end if;
      if have is null then continue; end if;
      v:=v||jsonb_build_object(vk,have+p_sign*r.qty);
      select coalesce(sum(value::int),0) into total from jsonb_each_text(v);
      d:=d||jsonb_build_object('variants',v,'stock',total,'soldOut',total<=0);
    else
      have:=nullif(d->>'stock','')::int;
      if have is null then continue; end if;
      if p_sign<0 and have<r.qty then raise exception 'الكمية المتاحة من % مش كفاية',r.name; end if;
      d:=d||jsonb_build_object('stock',have+p_sign*r.qty,'soldOut',case when have+p_sign*r.qty<=0 then true when have<=0 then false else coalesce((d->>'soldOut')::boolean,false) end);
    end if;
    update public.products set data=d where shop_id=p_shop and id=r.id;
  end loop;
end $function$
;

CREATE OR REPLACE FUNCTION public.create_order(p_shop_slug text, p_items jsonb, p_customer jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sid uuid; it jsonb; p jsonb; s jsonb; h json; ip text; rows jsonb := '[]'::jsonb;
  q int; used int; wanted jsonb := '{}'::jsonb; vk text; vused int; vwanted jsonb := '{}'::jsonb; n int; g text := p_customer->>'gov';
  mob text := p_customer->>'mobile'; pay text := p_customer->>'payment'; pay_from text := coalesce(p_customer->>'payFrom','');
  has_dep boolean; v_dep numeric := 0; has_vf boolean; has_card boolean; has_tr boolean; v_sub numeric := 0; v_fee numeric; o public.orders;
  code text := upper(trim(coalesce(p_customer->>'coupon',''))); pct int; v_disc numeric := 0;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if sid is null then raise exception 'المتجر غير موجود'; end if;
  if not public.shop_active(sid) then raise exception 'المتجر متوقف مؤقتًا ومش بيستقبل طلبات'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 20 then raise exception 'الحقيبة غير صالحة'; end if;
  if coalesce(length(p_customer->>'name'),0) not between 2 and 80
     or coalesce(mob,'') !~ '^01[0125][0-9]{8}$'
     or coalesce(length(p_customer->>'address'),0) not between 5 and 300
     or coalesce(length(p_customer->>'notes'),0)>500 then raise exception 'راجع بيانات التوصيل'; end if;
  if coalesce(length(g),0) not between 2 and 30 then raise exception 'اختار المحافظة'; end if;

  select data into s from public.settings where shop_id=sid;
  has_vf := coalesce(s->>'vodafoneCash','') <> '';
  has_card := coalesce(s->>'cardLink','') like 'https://%';
  has_tr := coalesce(s->>'transferInfo','') <> '';
  has_dep := (has_vf or has_tr) and coalesce(s->>'deposit','') <> '';
  if not coalesce((pay='vodafone' and has_vf) or (pay='card' and has_card) or (pay='transfer' and has_tr) or (pay='deposit' and has_dep) or (pay='cod' and (coalesce(s->>'cod','')='on' or (not has_vf and not has_card and not has_tr))),false) then
    raise exception 'اختار طريقة الدفع (حدّث الصفحة)'; end if;
  if pay='vodafone' and pay_from !~ '^01[0125][0-9]{8}$' then raise exception 'اكتب رقم فودافون كاش اللي هتحوّل منه'; end if;

  -- حماية من الطلبات الوهمية
  perform pg_advisory_xact_lock(hashtext(sid::text));
  h := nullif(current_setting('request.headers',true),'')::json;
  ip := coalesce(h->>'cf-connecting-ip', trim(split_part(h->>'x-forwarded-for',',',1)));
  if (select count(*) from public.orders where shop_id=sid and customer->>'mobile'=mob and status='new')>=2 then
    raise exception 'عندك طلبين لسه متأكدوش، تواصل مع المتجر'; end if;
  if ip <> '' and (select count(*) from public.orders where shop_id=sid and client_ip=ip and created_at>now()-interval '1 hour')>=10 then
    raise exception 'طلبات كتير من نفس الجهاز، جرّب بعد ساعة'; end if;
  if (select count(*) from public.orders where shop_id=sid and created_at>now()-interval '1 hour')>=60 then
    raise exception 'المتجر عليه ضغط، تواصل معاه على واتساب'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    select data into p from public.products where shop_id=sid and id=it->>'id';
    if p is null or p->>'soldOut'='true' or p->>'hidden'='true' then raise exception 'منتج في الحقيبة لم يعد متاحًا، حدّث الصفحة'; end if;
    q:=greatest(1,least(10,coalesce((it->>'qty')::int,1)));
    used:=coalesce((wanted->>(it->>'id'))::int,0)+q;
    if used>10 then raise exception 'أقصى كمية للمنتج الواحد ١٠'; end if;
    wanted:=wanted||jsonb_build_object(it->>'id',used);
    if (jsonb_array_length(coalesce(p->'sizes','[]'))>0 and not (p->'sizes') ? coalesce(it->>'size',''))
       or (jsonb_array_length(coalesce(p->'colors','[]'))>0 and not (p->'colors') ? coalesce(it->>'color','')) then raise exception 'اختار المقاس واللون من جديد'; end if;
    if jsonb_typeof(p->'variants')='object' and p->'variants'<>'{}'::jsonb then
      -- كمية مستقلة لكل مقاس ولون
      vk:=coalesce(it->>'size','')||'|'||coalesce(it->>'color','');
      vused:=coalesce((vwanted->>((it->>'id')||'|'||vk))::int,0)+q;
      vwanted:=vwanted||jsonb_build_object((it->>'id')||'|'||vk,vused);
      if coalesce((p->'variants'->>vk)::int,0)<vused then raise exception 'المقاس أو اللون المختار من % مش متاح بالكمية دي',p->>'name'; end if;
    else
      n:=nullif(p->>'stock','')::int;
      if n is not null and n<used then raise exception 'الكمية المتاحة من المنتج غير كافية'; end if;
    end if;
    v_sub:=v_sub+(p->>'price')::numeric*q;
    rows:=rows||jsonb_build_array(jsonb_build_object('id',it->>'id','name',p->>'name','price',(p->>'price')::numeric,'qty',q,'size',left(coalesce(it->>'size',''),40),'color',left(coalesce(it->>'color',''),40)));
  end loop;
  v_fee:=nullif(s->>'delivery','')::numeric;
  select coalesce((select trim(split_part(l,'=',2))::numeric from regexp_split_to_table(coalesce(s->>'zones',''),E'\n') l where trim(split_part(l,'=',1))=g limit 1),v_fee) into v_fee;
  if nullif(s->>'freeOver','') is not null and v_sub >= (s->>'freeOver')::numeric then v_fee:=0; end if;
  if code<>'' then
    pct := public.coupon_percent(sid,code);
    if pct is null then raise exception 'كود الخصم غير صحيح، امسحه أو صححه'; end if;
    v_disc := round(v_sub*pct/100.0);
  end if;
  if pay='deposit' then v_dep := ceil((v_sub-v_disc+coalesce(v_fee,0))/2); end if;
  insert into public.orders(shop_id,customer,items,sub,fee,total,client_ip,discount,coupon,stock_held)
  values(sid,jsonb_build_object('name',p_customer->>'name','mobile',mob,'gov',g,'address',p_customer->>'address','notes',coalesce(p_customer->>'notes',''),'payment',pay,'deposit',v_dep,'payFrom',case when pay='vodafone' then pay_from else '' end),rows,v_sub,v_fee,v_sub-v_disc+coalesce(v_fee,0),ip,v_disc,nullif(code,''),pay in ('vodafone','transfer','card','deposit'))
  returning * into o;
  -- الدفع المقدم بيحجز المخزون من ساعة الطلب
  if o.stock_held then perform public.move_stock(sid,o.items,-1); end if;
  return jsonb_build_object('id',o.id,'no',o.order_no,'items',o.items,'sub',o.sub,'fee',o.fee,'total',o.total,'discount',o.discount,'deposit',v_dep);
end $function$
;

-- ---------- الصور: JPG و PNG و WebP بحد أقصى ٥ ميجا ----------
update storage.buckets set file_size_limit=5242880, allowed_mime_types=array['image/jpeg','image/png','image/webp'] where id='images';

commit;


begin;
create table if not exists public.shop_counter (shop_id uuid primary key references public.shops(id) on delete cascade, last bigint not null);
alter table public.shop_counter enable row level security;
revoke all on public.shop_counter from anon, authenticated;
insert into public.shop_counter select shop_id, max(order_no) from public.orders group by shop_id on conflict do nothing;
alter table public.orders alter column order_no drop identity if exists;
create or replace function public.set_order_no() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  insert into public.shop_counter as c values(new.shop_id,1) on conflict(shop_id) do update set last=c.last+1 returning last into new.order_no;
  return new;
end $$;
drop trigger if exists orders_number on public.orders;
create trigger orders_number before insert on public.orders for each row execute function public.set_order_no();

create or replace function public.release_expired_holds() returns void language plpgsql security definer set search_path to '' as $$
declare r record;
begin
  for r in select o.id,o.shop_id,o.items from public.orders o left join public.settings s on s.shop_id=o.shop_id
    where o.status='new' and o.stock_held and o.customer->>'payment' in ('vodafone','transfer','card','deposit')
      and o.created_at < now() - make_interval(hours => case when s.data->>'holdHours' in ('2','6','12','24','48') then (s.data->>'holdHours')::int else 24 end)
    for update of o skip locked
  loop
    begin
      perform public.move_stock(r.shop_id,r.items,1);
      update public.orders set stock_held=false where id=r.id;
    exception when others then raise warning 'release failed for %: %', r.id, sqlerrm;
    end;
  end loop;
end $$;

create table if not exists public.stock_requests (shop_id uuid not null references public.shops(id) on delete cascade, product_id text not null, want text not null default '', mobile text not null, created_at timestamptz not null default now(), primary key(shop_id,product_id,want,mobile));
alter table public.stock_requests enable row level security;
revoke all on public.stock_requests from anon, authenticated;
grant select on public.stock_requests to authenticated;
drop policy if exists stock_requests_admin on public.stock_requests;
create policy stock_requests_admin on public.stock_requests for select to authenticated using (public.is_shop_admin(shop_id));
create or replace function public.request_stock(p_shop_slug text, p_product text, p_want text, p_mobile text) returns boolean language plpgsql security definer set search_path to '' as $$
declare sid uuid;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if not exists(select 1 from public.products where shop_id=sid and id=p_product) or coalesce(p_mobile,'') !~ '^01[0125][0-9]{8}$' then raise exception 'راجع البيانات'; end if;
  if (select count(*) from public.stock_requests where shop_id=sid and created_at>now()-interval '1 hour')>=60 then raise exception 'جرّب بعد شوية'; end if;
  insert into public.stock_requests(shop_id,product_id,want,mobile) values(sid,p_product,left(coalesce(p_want,''),80),p_mobile) on conflict do nothing;
  return true;
end $$;
revoke all on function public.set_order_no(), public.request_stock(text,text,text,text) from public, anon, authenticated;
grant execute on function public.request_stock(text,text,text,text) to anon, authenticated;
commit;


-- إصلاح الدفع: شغّله في SQL Editor
CREATE OR REPLACE FUNCTION public.create_order(p_shop_slug text, p_items jsonb, p_customer jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sid uuid; it jsonb; p jsonb; s jsonb; h json; ip text; rows jsonb := '[]'::jsonb;
  q int; used int; wanted jsonb := '{}'::jsonb; vk text; vused int; vwanted jsonb := '{}'::jsonb; n int; g text := p_customer->>'gov';
  mob text := p_customer->>'mobile'; pay text := p_customer->>'payment'; pay_from text := coalesce(p_customer->>'payFrom','');
  has_dep boolean; v_dep numeric := 0; has_vf boolean; has_card boolean; has_tr boolean; v_sub numeric := 0; v_fee numeric; o public.orders;
  code text := upper(trim(coalesce(p_customer->>'coupon',''))); pct int; v_disc numeric := 0;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if sid is null then raise exception 'المتجر غير موجود'; end if;
  if not public.shop_active(sid) then raise exception 'المتجر متوقف مؤقتًا ومش بيستقبل طلبات'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 20 then raise exception 'الحقيبة غير صالحة'; end if;
  if coalesce(length(p_customer->>'name'),0) not between 2 and 80
     or coalesce(mob,'') !~ '^01[0125][0-9]{8}$'
     or coalesce(length(p_customer->>'address'),0) not between 5 and 300
     or coalesce(length(p_customer->>'notes'),0)>500 then raise exception 'راجع بيانات التوصيل'; end if;
  if coalesce(length(g),0) not between 2 and 30 then raise exception 'اختار المحافظة'; end if;

  select data into s from public.settings where shop_id=sid;
  has_vf := coalesce(s->>'vodafoneCash','') <> '';
  has_card := coalesce(s->>'cardLink','') like 'https://%';
  has_tr := coalesce(s->>'transferInfo','') <> '';
  has_dep := coalesce(s->>'deposit','') <> '' and (coalesce(s->>'depositWallet','') <> '' or coalesce(s->>'depositInsta','') <> '' or coalesce(s->>'depositLink','') like 'https://%');
  if not coalesce((pay='vodafone' and has_vf) or (pay='card' and has_card) or (pay='transfer' and has_tr) or (pay='deposit' and has_dep) or (pay='cod' and (coalesce(s->>'cod','')='on' or (not has_vf and not has_card and not has_tr and not has_dep))),false) then
    raise exception 'اختار طريقة الدفع (حدّث الصفحة)'; end if;
  if pay='vodafone' and pay_from !~ '^01[0125][0-9]{8}$' then raise exception 'اكتب رقم فودافون كاش اللي هتحوّل منه'; end if;

  -- حماية من الطلبات الوهمية
  perform pg_advisory_xact_lock(hashtext(sid::text));
  h := nullif(current_setting('request.headers',true),'')::json;
  ip := coalesce(h->>'cf-connecting-ip', trim(split_part(h->>'x-forwarded-for',',',1)));
  if (select count(*) from public.orders where shop_id=sid and customer->>'mobile'=mob and status='new')>=2 then
    raise exception 'عندك طلبين لسه متأكدوش، تواصل مع المتجر'; end if;
  if ip <> '' and (select count(*) from public.orders where shop_id=sid and client_ip=ip and created_at>now()-interval '1 hour')>=10 then
    raise exception 'طلبات كتير من نفس الجهاز، جرّب بعد ساعة'; end if;
  if (select count(*) from public.orders where shop_id=sid and created_at>now()-interval '1 hour')>=60 then
    raise exception 'المتجر عليه ضغط، تواصل معاه على واتساب'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    select data into p from public.products where shop_id=sid and id=it->>'id';
    if p is null or p->>'soldOut'='true' or p->>'hidden'='true' then raise exception 'منتج في الحقيبة لم يعد متاحًا، حدّث الصفحة'; end if;
    q:=greatest(1,least(10,coalesce((it->>'qty')::int,1)));
    used:=coalesce((wanted->>(it->>'id'))::int,0)+q;
    if used>10 then raise exception 'أقصى كمية للمنتج الواحد ١٠'; end if;
    wanted:=wanted||jsonb_build_object(it->>'id',used);
    if (jsonb_array_length(coalesce(p->'sizes','[]'))>0 and not (p->'sizes') ? coalesce(it->>'size',''))
       or (jsonb_array_length(coalesce(p->'colors','[]'))>0 and not (p->'colors') ? coalesce(it->>'color','')) then raise exception 'اختار المقاس واللون من جديد'; end if;
    if jsonb_typeof(p->'variants')='object' and p->'variants'<>'{}'::jsonb then
      -- كمية مستقلة لكل مقاس ولون
      vk:=coalesce(it->>'size','')||'|'||coalesce(it->>'color','');
      vused:=coalesce((vwanted->>((it->>'id')||'|'||vk))::int,0)+q;
      vwanted:=vwanted||jsonb_build_object((it->>'id')||'|'||vk,vused);
      if coalesce((p->'variants'->>vk)::int,0)<vused then raise exception 'المقاس أو اللون المختار من % مش متاح بالكمية دي',p->>'name'; end if;
    else
      n:=nullif(p->>'stock','')::int;
      if n is not null and n<used then raise exception 'الكمية المتاحة من المنتج غير كافية'; end if;
    end if;
    v_sub:=v_sub+(p->>'price')::numeric*q;
    rows:=rows||jsonb_build_array(jsonb_build_object('id',it->>'id','name',p->>'name','price',(p->>'price')::numeric,'qty',q,'size',left(coalesce(it->>'size',''),40),'color',left(coalesce(it->>'color',''),40)));
  end loop;
  v_fee:=nullif(s->>'delivery','')::numeric;
  select coalesce((select trim(split_part(l,'=',2))::numeric from regexp_split_to_table(coalesce(s->>'zones',''),E'\n') l where trim(split_part(l,'=',1))=g limit 1),v_fee) into v_fee;
  if nullif(s->>'freeOver','') is not null and v_sub >= (s->>'freeOver')::numeric then v_fee:=0; end if;
  if code<>'' then
    pct := public.coupon_percent(sid,code);
    if pct is null then raise exception 'كود الخصم غير صحيح، امسحه أو صححه'; end if;
    v_disc := round(v_sub*pct/100.0);
  end if;
  if pay='deposit' then v_dep := ceil((v_sub-v_disc+coalesce(v_fee,0))/2); end if;
  insert into public.orders(shop_id,customer,items,sub,fee,total,client_ip,discount,coupon,stock_held)
  values(sid,jsonb_build_object('name',p_customer->>'name','mobile',mob,'gov',g,'address',p_customer->>'address','notes',coalesce(p_customer->>'notes',''),'payment',pay,'deposit',v_dep,'payFrom',case when pay='vodafone' then pay_from else '' end),rows,v_sub,v_fee,v_sub-v_disc+coalesce(v_fee,0),ip,v_disc,nullif(code,''),pay in ('vodafone','transfer','card','deposit'))
  returning * into o;
  -- الدفع المقدم بيحجز المخزون من ساعة الطلب
  if o.stock_held then perform public.move_stock(sid,o.items,-1); end if;
  return jsonb_build_object('id',o.id,'no',o.order_no,'items',o.items,'sub',o.sub,'fee',o.fee,'total',o.total,'discount',o.discount,'deposit',v_dep);
end $function$
;


-- الملف رقم 5: شغّله بعد 4. لو شغّلت 2 أو 4 تاني، شغّله بعدهم.
begin;
create or replace function public.shop_id_by_slug(p_slug text) returns uuid language sql stable security definer set search_path to '' as $$ select id from public.shops where slug=p_slug $$;
create or replace function public.shop_public(p_slug text) returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('id',s.id,'active',public.shop_active(s.id),
    'settings',coalesce((select data from public.settings where shop_id=s.id),'{}'::jsonb),
    'products',case when public.shop_active(s.id) then coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'data',t.data) order by t.created_at desc)
      from (select id,data,created_at from public.products where shop_id=s.id and coalesce(data->>'hidden','false')<>'true' order by created_at desc limit 1000) t),'[]'::jsonb) else '[]'::jsonb end)
  from public.shops s where s.slug=p_slug
$$;
-- مفيش قراءة مباشرة للزوار من الجداول
drop policy if exists shops_public_read on public.shops;
drop policy if exists settings_public_read on public.settings;
drop policy if exists products_public_read on public.products;
revoke select on public.shops, public.settings, public.products from anon;

-- محاولات الكود الغلط
create table if not exists public.coupon_misses (shop_id uuid not null references public.shops(id) on delete cascade, ip text not null, at timestamptz not null default now());
alter table public.coupon_misses enable row level security;
revoke all on public.coupon_misses from anon, authenticated;
create or replace function public.client_ip() returns text language sql stable set search_path to '' as $$
  select coalesce(nullif(current_setting('request.headers',true),'')::json->>'cf-connecting-ip', trim(split_part(nullif(current_setting('request.headers',true),'')::json->>'x-forwarded-for',',',1)), '') $$;
create or replace function public.coupon_blocked(p_shop uuid) returns boolean language sql stable security definer set search_path to '' as $$
  select count(*)>=10 from public.coupon_misses where shop_id=p_shop and ip=public.client_ip() and at>now()-interval '1 hour' $$;
create or replace function public.coupon_miss(p_shop uuid) returns void language sql security definer set search_path to '' as $$
  delete from public.coupon_misses where at<now()-interval '1 day';
  insert into public.coupon_misses(shop_id,ip) select p_shop,public.client_ip() where not public.coupon_blocked(p_shop) $$;

-- الكود=النسبة=آخر يوم=عدد المرات
create or replace function public.coupon_percent(p_shop uuid, p_code text) returns integer language sql stable security definer set search_path to '' as $$
  select trim(split_part(l,'=',2))::int from public.shop_private s, regexp_split_to_table(s.coupons,E'\n') l
  where s.shop_id=p_shop and not public.coupon_blocked(p_shop)
    and upper(trim(split_part(l,'=',1)))=upper(trim(p_code))
    and trim(split_part(l,'=',2)) ~ '^([1-9]|[1-8][0-9]|90)$'
    and (trim(split_part(l,'=',3))='' or trim(split_part(l,'=',3)) >= to_char(now() at time zone 'Africa/Cairo','YYYY-MM-DD'))
    and case when trim(split_part(l,'=',4)) ~ '^[0-9]{1,6}$' then
      (select count(*) from public.orders o where o.shop_id=p_shop and upper(o.coupon)=upper(trim(p_code)) and o.status<>'cancelled') < trim(split_part(l,'=',4))::int else true end
  limit 1 $$;
create or replace function public.check_coupon(p_shop_slug text, p_code text) returns integer language plpgsql security definer set search_path to '' as $$
declare sid uuid; r integer;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if sid is null then return null; end if;
  r := public.coupon_percent(sid,p_code);
  if r is null then perform public.coupon_miss(sid); end if;
  return r;
end $$;
revoke all on function public.client_ip(), public.coupon_blocked(uuid), public.coupon_miss(uuid), public.coupon_percent(uuid,text) from public, anon, authenticated;
revoke all on function public.shop_id_by_slug(text), public.shop_public(text) from public;
grant execute on function public.shop_id_by_slug(text), public.shop_public(text) to anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_order(p_shop_slug text, p_items jsonb, p_customer jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sid uuid; it jsonb; p jsonb; s jsonb; h json; ip text; rows jsonb := '[]'::jsonb;
  q int; used int; wanted jsonb := '{}'::jsonb; vk text; vused int; vwanted jsonb := '{}'::jsonb; n int; g text := p_customer->>'gov';
  mob text := p_customer->>'mobile'; pay text := p_customer->>'payment'; pay_from text := coalesce(p_customer->>'payFrom','');
  has_dep boolean; v_dep numeric := 0; has_vf boolean; has_card boolean; has_tr boolean; v_sub numeric := 0; v_fee numeric; o public.orders;
  code text := upper(trim(coalesce(p_customer->>'coupon',''))); pct int; v_disc numeric := 0;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if sid is null then raise exception 'المتجر غير موجود'; end if;
  if not public.shop_active(sid) then raise exception 'المتجر متوقف مؤقتًا ومش بيستقبل طلبات'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 20 then raise exception 'الحقيبة غير صالحة'; end if;
  if coalesce(length(p_customer->>'name'),0) not between 2 and 80
     or coalesce(mob,'') !~ '^01[0125][0-9]{8}$'
     or coalesce(length(p_customer->>'address'),0) not between 5 and 300
     or coalesce(length(p_customer->>'notes'),0)>500 then raise exception 'راجع بيانات التوصيل'; end if;
  if coalesce(length(g),0) not between 2 and 30 then raise exception 'اختار المحافظة'; end if;

  select data into s from public.settings where shop_id=sid;
  has_vf := coalesce(s->>'vodafoneCash','') <> '';
  has_card := coalesce(s->>'cardLink','') like 'https://%';
  has_tr := coalesce(s->>'transferInfo','') <> '';
  has_dep := coalesce(s->>'deposit','') <> '' and (coalesce(s->>'depositWallet','') <> '' or coalesce(s->>'depositInsta','') <> '' or coalesce(s->>'depositLink','') like 'https://%');
  if not coalesce((pay='vodafone' and has_vf) or (pay='card' and has_card) or (pay='transfer' and has_tr) or (pay='deposit' and has_dep) or (pay='cod' and (coalesce(s->>'cod','')='on' or (not has_vf and not has_card and not has_tr and not has_dep))),false) then
    raise exception 'اختار طريقة الدفع (حدّث الصفحة)'; end if;
  if pay='vodafone' and pay_from !~ '^01[0125][0-9]{8}$' then raise exception 'اكتب رقم فودافون كاش اللي هتحوّل منه'; end if;

  -- حماية من الطلبات الوهمية
  perform pg_advisory_xact_lock(hashtext(sid::text));
  h := nullif(current_setting('request.headers',true),'')::json;
  ip := coalesce(h->>'cf-connecting-ip', trim(split_part(h->>'x-forwarded-for',',',1)));
  if (select count(*) from public.orders where shop_id=sid and customer->>'mobile'=mob and status='new')>=2 then
    raise exception 'عندك طلبين لسه متأكدوش، تواصل مع المتجر'; end if;
  if ip <> '' and (select count(*) from public.orders where shop_id=sid and client_ip=ip and created_at>now()-interval '1 hour')>=5 then
    raise exception 'طلبات كتير من نفس الجهاز، جرّب بعد ساعة'; end if;
  if ip <> '' and (select count(*) from public.orders where shop_id=sid and client_ip=ip and status='new' and created_at>now()-interval '1 day')>=8 then
    raise exception 'عندك طلبات كتير لسه متأكدتش، تواصل مع المتجر'; end if;
  if (select count(*) from public.orders where shop_id=sid and created_at>now()-interval '1 hour')>=300 then
    raise exception 'المتجر عليه ضغط، تواصل معاه على واتساب'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    select data into p from public.products where shop_id=sid and id=it->>'id';
    if p is null or p->>'soldOut'='true' or p->>'hidden'='true' then raise exception 'منتج في الحقيبة لم يعد متاحًا، حدّث الصفحة'; end if;
    q:=greatest(1,least(10,coalesce((it->>'qty')::int,1)));
    used:=coalesce((wanted->>(it->>'id'))::int,0)+q;
    if used>10 then raise exception 'أقصى كمية للمنتج الواحد ١٠'; end if;
    wanted:=wanted||jsonb_build_object(it->>'id',used);
    if (jsonb_array_length(coalesce(p->'sizes','[]'))>0 and not (p->'sizes') ? coalesce(it->>'size',''))
       or (jsonb_array_length(coalesce(p->'colors','[]'))>0 and not (p->'colors') ? coalesce(it->>'color','')) then raise exception 'اختار المقاس واللون من جديد'; end if;
    if jsonb_typeof(p->'variants')='object' and p->'variants'<>'{}'::jsonb then
      -- كمية مستقلة لكل مقاس ولون
      vk:=coalesce(it->>'size','')||'|'||coalesce(it->>'color','');
      vused:=coalesce((vwanted->>((it->>'id')||'|'||vk))::int,0)+q;
      vwanted:=vwanted||jsonb_build_object((it->>'id')||'|'||vk,vused);
      if coalesce((p->'variants'->>vk)::int,0)<vused then raise exception 'المقاس أو اللون المختار من % مش متاح بالكمية دي',p->>'name'; end if;
    else
      n:=nullif(p->>'stock','')::int;
      if n is not null and n<used then raise exception 'الكمية المتاحة من المنتج غير كافية'; end if;
    end if;
    v_sub:=v_sub+(p->>'price')::numeric*q;
    rows:=rows||jsonb_build_array(jsonb_build_object('id',it->>'id','name',p->>'name','price',(p->>'price')::numeric,'qty',q,'size',left(coalesce(it->>'size',''),40),'color',left(coalesce(it->>'color',''),40)));
  end loop;
  v_fee:=nullif(s->>'delivery','')::numeric;
  select coalesce((select trim(split_part(l,'=',2))::numeric from regexp_split_to_table(coalesce(s->>'zones',''),E'\n') l where trim(split_part(l,'=',1))=g limit 1),v_fee) into v_fee;
  if nullif(s->>'freeOver','') is not null and v_sub >= (s->>'freeOver')::numeric then v_fee:=0; end if;
  if code<>'' then
    pct := public.coupon_percent(sid,code);
    if pct is null then perform public.coupon_miss(sid); return jsonb_build_object('error','كود الخصم غير صحيح أو انتهى، امسحه وكمّل'); end if;
    v_disc := round(v_sub*pct/100.0);
  end if;
  if pay='deposit' then v_dep := ceil((v_sub-v_disc+coalesce(v_fee,0))/2); end if;
  insert into public.orders(shop_id,customer,items,sub,fee,total,client_ip,discount,coupon,stock_held)
  values(sid,jsonb_build_object('name',p_customer->>'name','mobile',mob,'gov',g,'address',p_customer->>'address','notes',coalesce(p_customer->>'notes',''),'payment',pay,'deposit',v_dep,'payFrom',case when pay='vodafone' then pay_from else '' end),rows,v_sub,v_fee,v_sub-v_disc+coalesce(v_fee,0),ip,v_disc,nullif(code,''),pay in ('vodafone','transfer','card','deposit'))
  returning * into o;
  -- الدفع المقدم بيحجز المخزون من ساعة الطلب
  if o.stock_held then perform public.move_stock(sid,o.items,-1); end if;
  return jsonb_build_object('id',o.id,'no',o.order_no,'items',o.items,'sub',o.sub,'fee',o.fee,'total',o.total,'discount',o.discount,'deposit',v_dep);
end $function$
;
;
commit;


-- تحديث الإصلاحات. شغّله مرة من SQL Editor على القاعدة الشغالة.
-- مش بيمسح أي بيانات، ولو شغلته تاني مفيش مشكلة.
begin;
do $$ begin
  if to_regprocedure('public.coupon_miss(uuid)') is null or to_regclass('public.stock_requests') is null then
    raise exception 'القاعدة ناقصها تحديثات قديمة، ماتشغلش الملف ده وابعت للمطور';
  end if;
end $$;

-- طلبات «بلغني لما يتوفر»: ماتتقبلش والمتجر متوقف، وصاحب المتجر يقدر يمسحها
create or replace function public.request_stock(p_shop_slug text, p_product text, p_want text, p_mobile text) returns boolean language plpgsql security definer set search_path to '' as $$
declare sid uuid;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if sid is not null and not public.shop_active(sid) then raise exception 'المتجر متوقف مؤقتًا'; end if;
  if not exists(select 1 from public.products where shop_id=sid and id=p_product) or coalesce(p_mobile,'') !~ '^01[0125][0-9]{8}$' then raise exception 'راجع البيانات'; end if;
  if (select count(*) from public.stock_requests where shop_id=sid and created_at>now()-interval '1 hour')>=60 then raise exception 'جرّب بعد شوية'; end if;
  insert into public.stock_requests(shop_id,product_id,want,mobile) values(sid,p_product,left(coalesce(p_want,''),80),p_mobile) on conflict do nothing;
  return true;
end $$;
grant delete on public.stock_requests to authenticated;
drop policy if exists stock_requests_admin_delete on public.stock_requests;
create policy stock_requests_admin_delete on public.stock_requests for delete to authenticated using (public.is_shop_admin(shop_id));

-- رقم الإشعار: يقبل 01 و +20 و 0020
create or replace function public.send_notify(p_shop uuid, p_text text) returns boolean language plpgsql security definer set search_path to '' as $$
declare v record; ph text;
begin
  select * into v from public.shop_private where shop_id=p_shop;
  if not found or v.notify_phone='' or v.notify_key='' then return false; end if;
  ph := regexp_replace(regexp_replace(v.notify_phone,'[^0-9]','','g'),'^00','');
  if ph ~ '^01' then ph := '2'||ph; end if;
  perform net.http_get(url:='https://api.callmebot.com/whatsapp.php', params:=jsonb_build_object('phone','+'||ph,'text',p_text,'apikey',v.notify_key));
  return true;
end $$;

-- مدة الحجز: ساعة كمان، والافتراضي 6 ساعات
create or replace function public.release_expired_holds() returns void language plpgsql security definer set search_path to '' as $$
declare r record;
begin
  for r in select o.id,o.shop_id,o.items from public.orders o left join public.settings s on s.shop_id=o.shop_id
    where o.status='new' and o.stock_held and o.customer->>'payment' in ('vodafone','transfer','card','deposit')
      and o.created_at < now() - make_interval(hours => case when s.data->>'holdHours' in ('1','2','6','12','24','48') then (s.data->>'holdHours')::int else 6 end)
    for update of o skip locked
  loop
    begin
      perform public.move_stock(r.shop_id,r.items,1);
      update public.orders set stock_held=false where id=r.id;
    exception when others then raise warning 'release failed for %: %', r.id, sqlerrm;
    end;
  end loop;
end $$;

-- الطلب: منع التكرار + اختيار «من غير حجز»
CREATE OR REPLACE FUNCTION public.create_order(p_shop_slug text, p_items jsonb, p_customer jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sid uuid; it jsonb; p jsonb; s jsonb; h json; ip text; rows jsonb := '[]'::jsonb;
  q int; used int; wanted jsonb := '{}'::jsonb; vk text; vused int; vwanted jsonb := '{}'::jsonb; n int; g text := p_customer->>'gov';
  mob text := p_customer->>'mobile'; pay text := p_customer->>'payment'; pay_from text := coalesce(p_customer->>'payFrom','');
  has_dep boolean; v_dep numeric := 0; has_vf boolean; has_card boolean; has_tr boolean; v_sub numeric := 0; v_fee numeric; o public.orders;
  code text := upper(trim(coalesce(p_customer->>'coupon',''))); pct int; v_disc numeric := 0;
  req text := coalesce(p_customer->>'req',''); prepaid boolean; no_hold boolean;
begin
  select id into sid from public.shops where slug=p_shop_slug;
  if sid is null then raise exception 'المتجر غير موجود'; end if;
  if not public.shop_active(sid) then raise exception 'المتجر متوقف مؤقتًا ومش بيستقبل طلبات'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 20 then raise exception 'الحقيبة غير صالحة'; end if;
  if coalesce(length(p_customer->>'name'),0) not between 2 and 80
     or coalesce(mob,'') !~ '^01[0125][0-9]{8}$'
     or coalesce(length(p_customer->>'address'),0) not between 5 and 300
     or coalesce(length(p_customer->>'notes'),0)>500 then raise exception 'راجع بيانات التوصيل'; end if;
  if coalesce(length(g),0) not between 2 and 30 then raise exception 'اختار المحافظة'; end if;

  select data into s from public.settings where shop_id=sid;
  has_vf := coalesce(s->>'vodafoneCash','') <> '';
  has_card := coalesce(s->>'cardLink','') like 'https://%';
  has_tr := coalesce(s->>'transferInfo','') <> '';
  has_dep := coalesce(s->>'deposit','') <> '' and (coalesce(s->>'depositWallet','') <> '' or coalesce(s->>'depositInsta','') <> '' or coalesce(s->>'depositLink','') like 'https://%');
  if not coalesce((pay='vodafone' and has_vf) or (pay='card' and has_card) or (pay='transfer' and has_tr) or (pay='deposit' and has_dep) or (pay='cod' and (coalesce(s->>'cod','')='on' or (not has_vf and not has_card and not has_tr and not has_dep))),false) then
    raise exception 'اختار طريقة الدفع (حدّث الصفحة)'; end if;
  if pay='vodafone' and pay_from !~ '^01[0125][0-9]{8}$' then raise exception 'اكتب رقم فودافون كاش اللي هتحوّل منه'; end if;

  -- حماية من الطلبات الوهمية
  perform pg_advisory_xact_lock(hashtext(sid::text));
  h := nullif(current_setting('request.headers',true),'')::json;
  ip := coalesce(h->>'cf-connecting-ip', trim(split_part(h->>'x-forwarded-for',',',1)));
  -- لو الزبون بعت نفس الطلب تاني (النت قطع)، رجّع الطلب اللي اتسجل بدل ما تسجل واحد جديد
  if req ~ '^[A-Za-z0-9_-]{8,64}$' then
    select * into o from public.orders where shop_id=sid and customer->>'mobile'=mob and customer->>'req'=req
      and status<>'cancelled' and created_at>now()-interval '1 day' limit 1;
    if o.id is not null then
      return jsonb_build_object('id',o.id,'no',o.order_no,'items',o.items,'sub',o.sub,'fee',o.fee,'total',o.total,'discount',o.discount,'deposit',coalesce((o.customer->>'deposit')::numeric,0));
    end if;
  end if;
  if (select count(*) from public.orders where shop_id=sid and customer->>'mobile'=mob and status='new')>=2 then
    raise exception 'عندك طلبين لسه متأكدوش، تواصل مع المتجر'; end if;
  if ip <> '' and (select count(*) from public.orders where shop_id=sid and client_ip=ip and created_at>now()-interval '1 hour')>=5 then
    raise exception 'طلبات كتير من نفس الجهاز، جرّب بعد ساعة'; end if;
  if ip <> '' and (select count(*) from public.orders where shop_id=sid and client_ip=ip and status='new' and created_at>now()-interval '1 day')>=8 then
    raise exception 'عندك طلبات كتير لسه متأكدتش، تواصل مع المتجر'; end if;
  if (select count(*) from public.orders where shop_id=sid and created_at>now()-interval '1 hour')>=300 then
    raise exception 'المتجر عليه ضغط، تواصل معاه على واتساب'; end if;

  for it in select * from jsonb_array_elements(p_items) loop
    select data into p from public.products where shop_id=sid and id=it->>'id';
    if p is null or p->>'soldOut'='true' or p->>'hidden'='true' then raise exception 'منتج في الحقيبة لم يعد متاحًا، حدّث الصفحة'; end if;
    q:=greatest(1,least(10,coalesce((it->>'qty')::int,1)));
    used:=coalesce((wanted->>(it->>'id'))::int,0)+q;
    if used>10 then raise exception 'أقصى كمية للمنتج الواحد ١٠'; end if;
    wanted:=wanted||jsonb_build_object(it->>'id',used);
    if (jsonb_array_length(coalesce(p->'sizes','[]'))>0 and not (p->'sizes') ? coalesce(it->>'size',''))
       or (jsonb_array_length(coalesce(p->'colors','[]'))>0 and not (p->'colors') ? coalesce(it->>'color','')) then raise exception 'اختار المقاس واللون من جديد'; end if;
    if jsonb_typeof(p->'variants')='object' and p->'variants'<>'{}'::jsonb then
      -- كمية مستقلة لكل مقاس ولون
      vk:=coalesce(it->>'size','')||'|'||coalesce(it->>'color','');
      vused:=coalesce((vwanted->>((it->>'id')||'|'||vk))::int,0)+q;
      vwanted:=vwanted||jsonb_build_object((it->>'id')||'|'||vk,vused);
      if coalesce((p->'variants'->>vk)::int,0)<vused then raise exception 'المقاس أو اللون المختار من % مش متاح بالكمية دي',p->>'name'; end if;
    else
      n:=nullif(p->>'stock','')::int;
      if n is not null and n<used then raise exception 'الكمية المتاحة من المنتج غير كافية'; end if;
    end if;
    v_sub:=v_sub+(p->>'price')::numeric*q;
    rows:=rows||jsonb_build_array(jsonb_build_object('id',it->>'id','name',p->>'name','price',(p->>'price')::numeric,'qty',q,'size',left(coalesce(it->>'size',''),40),'color',left(coalesce(it->>'color',''),40)));
  end loop;
  v_fee:=nullif(s->>'delivery','')::numeric;
  select coalesce((select trim(split_part(l,'=',2))::numeric from regexp_split_to_table(coalesce(s->>'zones',''),E'\n') l where trim(split_part(l,'=',1))=g limit 1),v_fee) into v_fee;
  if nullif(s->>'freeOver','') is not null and v_sub >= (s->>'freeOver')::numeric then v_fee:=0; end if;
  if code<>'' then
    pct := public.coupon_percent(sid,code);
    if pct is null then perform public.coupon_miss(sid); return jsonb_build_object('error','كود الخصم غير صحيح أو انتهى، امسحه وكمّل'); end if;
    v_disc := round(v_sub*pct/100.0);
  end if;
  if pay='deposit' then v_dep := ceil((v_sub-v_disc+coalesce(v_fee,0))/2); end if;
  prepaid := pay in ('vodafone','transfer','card','deposit');
  no_hold := prepaid and coalesce(s->>'holdHours','')='0';
  insert into public.orders(shop_id,customer,items,sub,fee,total,client_ip,discount,coupon,stock_held)
  values(sid,jsonb_build_object('name',p_customer->>'name','mobile',mob,'gov',g,'address',p_customer->>'address','notes',coalesce(p_customer->>'notes',''),'payment',pay,'deposit',v_dep,'payFrom',case when pay='vodafone' then pay_from else '' end,'req',req,'noHold',no_hold),rows,v_sub,v_fee,v_sub-v_disc+coalesce(v_fee,0),ip,v_disc,nullif(code,''),prepaid and not no_hold)
  returning * into o;
  -- الدفع المقدم بيحجز المخزون من ساعة الطلب
  if o.stock_held then perform public.move_stock(sid,o.items,-1); end if;
  return jsonb_build_object('id',o.id,'no',o.order_no,'items',o.items,'sub',o.sub,'fee',o.fee,'total',o.total,'discount',o.discount,'deposit',v_dep);
end $function$;
commit;
