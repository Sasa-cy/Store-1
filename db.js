"use strict";
/* Multi-tenant Supabase adapter. A shop is selected by ?shop=slug.
   Public anon key only. Tenant authorization is enforced by RLS and RPC. */
const DB = (() => {
  const cfg=window.STORE_CONFIG||{};
  const URL_=String(cfg.supabaseUrl||"").replace(/\/+$/,""), KEY=String(cfg.supabaseKey||"");
  const params=new URLSearchParams(location.search);
  const SLUG=(params.get("shop")||"").toLowerCase();
  const newId=p=>p+Date.now().toString(36)+Math.random().toString(36).slice(2,7);
  const SAMPLES=[
    {id:"s1",name:"قميص كلاسيكي",price:520,oldPrice:650,category:"رجالي",sizes:["M","L","XL"],colors:["أبيض","أسود"],description:"قميص بتصميم بسيط يناسب إطلالتك اليومية."},
    {id:"s2",name:"فستان يومي",price:780,category:"حريمي",sizes:["S","M","L"],colors:["بيج","أسود"],description:"تصميم أنيق ومريح للمناسبات اليومية.",isNew:true}
  ];
  function local(){let state={settings:{},products:SAMPLES,orders:[],pass:""};try{state=JSON.parse(localStorage.getItem("demo_store"))||state}catch{}
    const priv=()=>state.priv||{notify_phone:"",notify_key:"",coupons:""},no=m=>async()=>{throw Error(m+" مش متاح في وضع التجربة")};
    const hash=async t=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(t)))].map(b=>b.toString(16).padStart(2,"0")).join("");
    const api={mode:"local",
      async getPrivate(){return priv()},async savePrivate(v){state.priv=v},async listReviews(){return []},async listRequests(){return state.requests||[]},async deleteRequest(w){state.requests=(state.requests||[]).filter(x=>!(x.product_id===w.product_id&&x.want===w.want&&x.mobile===w.mobile))},async requestStock(product_id,want,mobile){(state.requests||=[]).unshift({product_id,want,mobile})},
      async checkCoupon(c){const l=priv().coupons.split("\n").map(x=>x.split("=").map(y=>y.trim())).find(x=>x[0]===c.toUpperCase());return l?Number(l[1]):null},
      async trackOrder(n,m){return state.orders.find(o=>o.no===n&&o.customer.mobile===m)||null},
      async report(){const d=state.orders.filter(o=>["confirmed","shipped","done"].includes(o.status)),q={};d.forEach(o=>o.items.forEach(i=>q[i.name]=(q[i.name]||0)+i.qty));return {periods:[{name:"كل الوقت",count:d.length,total:d.reduce((a,o)=>a+o.total-(o.fee||0),0)}],top:Object.entries(q).map(([name,qty])=>({name,qty}))}},
      async backup(){const {pass,...d}=state;return d},testNotify:no("الإشعار"),recover:no("استرجاع كلمة السر"),
      async load(admin){return {status:{active:true},settings:normalizeSettings(state.settings),products:state.products.map(normalizeProduct).filter(p=>admin||!p.hidden)}},
      async hasAccount(){return !!state.pass},async isLoggedIn(){return sessionStorage.getItem("shop_session")===state.pass&&!!state.pass},
      async register(p){state.pass=await hash(p);sessionStorage.setItem("shop_session",state.pass)},
      async login(_,p){if(await hash(p)!==state.pass)throw Error("كلمة السر غير صحيحة");sessionStorage.setItem("shop_session",state.pass)},
      async logout(){sessionStorage.removeItem("shop_session")},async changePassword(p){await this.register(p)},
      async saveSettings(s){state.settings=s;return s},async saveProduct(p){delete p.base;p.id||=newId("p");let i=state.products.findIndex(x=>x.id===p.id);if(i<0)state.products.unshift(p);else state.products[i]=p;return p},
      async deleteProduct(p){state.products=state.products.filter(x=>x.id!==p.id)},
      async createOrder(items,c){const rows=items.map(x=>({...x,...state.products.find(p=>p.id===x.id)}));const o={id:newId("o"),no:1001+state.orders.length,createdAt:new Date().toISOString(),status:"new",customer:c,items:rows,...orderTotals(rows,state.settings,c.gov)};const pct=c.coupon&&await api.checkCoupon(c.coupon);if(pct){o.coupon=c.coupon;o.discount=Math.round(o.sub*pct/100);o.total-=o.discount}state.orders.unshift(o);return o},
      async listOrders(){return state.orders},async setOrderStatus(id,status){state.orders=state.orders.map(o=>o.id===id?{...o,status}:o)},async deleteOrder(id){state.orders=state.orders.filter(o=>o.id!==id)}};
    for(const k of ["register","saveSettings","saveProduct","deleteProduct","createOrder","setOrderStatus","deleteOrder","savePrivate","requestStock","deleteRequest"]){const f=api[k].bind(api);api[k]=async(...a)=>{const r=await f(...a);localStorage.setItem("demo_store",JSON.stringify(state));return r}}
    return api;
  }
  function remote(){
    const SESSION="sasa_auth_"+SLUG;
    const read=()=>{try{return JSON.parse(localStorage.getItem(SESSION))}catch{return null}};
    const write=s=>s?localStorage.setItem(SESSION,JSON.stringify({access:s.access_token,refresh:s.refresh_token,until:Date.now()+(s.expires_in-60)*1000})):localStorage.removeItem(SESSION);
    async function send(path,{method="GET",body,token,headers={}}={}){
      const h={apikey:KEY,...headers};if(token)h.Authorization="Bearer "+token;
      if(body!==undefined&&!(body instanceof Blob)){h["Content-Type"]="application/json";body=JSON.stringify(body)}
      let r,t;
      try{r=await fetch(URL_+path,{method,headers:h,body,cache:"no-store",signal:AbortSignal.timeout?.(body instanceof Blob?90000:25000)});t=await r.text()}
      catch{throw Error("تعذر الاتصال، اتأكد من النت وجرّب تاني")}
      let j;try{j=JSON.parse(t)}catch{}
      if(!r.ok)throw Object.assign(Error(arabicError(j?.message||j?.msg||j?.error_description,r.status)),{status:r.status,code:j?.code});return j;
    }
    /* رسائل Supabase بالإنجليزي تتحول لعربي مفهوم */
    function arabicError(m,status){
      if(/[\u0600-\u06FF]/.test(m||""))return m;
      if(/invalid login/i.test(m))return "الإيميل أو كلمة السر غير صحيحة";
      if(/email not confirmed/i.test(m))return "الإيميل لسه متفعلش، فعّله من لوحة Supabase";
      if(/different from the old/i.test(m))return "كلمة السر الجديدة لازم تكون غير القديمة";
      if(/password/i.test(m))return "كلمة السر ضعيفة، اختار كلمة أطول";
      if(/jwt|refresh token/i.test(m)||status===401)return "الجلسة انتهت، سجّل الدخول من جديد";
      if(/row-level security/i.test(m))return "مفيش صلاحية، أو اشتراك المتجر انتهى";
      if(status===429)return "محاولات كتير، استنى شوية وجرّب تاني";
      if(status===413||/too large|maximum allowed size/i.test(m))return "الملف كبير جدًا";
      return "حصل خطأ في الخادم ("+status+")";
    }
    let refreshing=null;
    async function token(){const s=read();if(!s)return null;if(Date.now()<s.until)return s.access;
      refreshing||=send("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:{refresh_token:s.refresh}}).then(n=>{write(n);return n.access_token}).catch(e=>{if([400,401,403].includes(e.status)){write(null);return null}throw e}).finally(()=>{refreshing=null});
      return refreshing}
    async function owner(path,opts={}){const t=await token();if(!t)throw Object.assign(Error("الجلسة انتهت، سجّل الدخول من جديد"),{expired:true});return send(path,{...opts,token:t})}
    async function shop(){if(!SLUG)throw Error("رابط المتجر ناقص. أضف ?shop=اسم-المتجر");const id=await send("/rest/v1/rpc/shop_id_by_slug",{method:"POST",body:{p_slug:SLUG}});if(!id)throw Error("المتجر غير موجود");return {id}}
    const CACHE="shop_cache:"+SLUG, TTL=600000; /* 10 دقايق */
    const dropCache=()=>{try{localStorage.removeItem(CACHE)}catch{}};
    let SHOP=null;const shopId=async()=> (SHOP ||= await shop()).id;
    const prefix=async()=>`${URL_}/storage/v1/object/public/images/${await shopId()}/`;
    async function smaller(b){const i=await createImageBitmap(b),k=Math.min(1,600/Math.max(i.width,i.height)),c=document.createElement("canvas");c.width=Math.round(i.width*k);c.height=Math.round(i.height*k);c.getContext("2d").drawImage(i,0,0,c.width,c.height);return new Promise((ok,no)=>c.toBlob(x=>x?ok(x):no(Error("تعذر تصغير الصورة")),b.type,0.8))}
    const put=(name,b)=>owner("/storage/v1/object/images/"+name,{method:"POST",body:b,headers:{"Content-Type":b.type,"cache-control":"max-age=31536000"}});
    async function upload(src,thumb){if(!src?.startsWith("data:"))return src;const b=await(await fetch(src)).blob(),name=`${await shopId()}/${newId("img")}${thumb?"_ht":""}.${({"image/png":"png","image/webp":"webp"})[b.type]||"jpg"}`;if(thumb)await put(name.replace("_ht.","_th."),await smaller(b));await put(name,b);return URL_+"/storage/v1/object/public/images/"+name}
    async function removeImages(urls){const pre=await prefix(),names=urls.filter(x=>x?.startsWith(pre)).map(x=>x.slice(pre.length)).flatMap(n=>n.includes("_ht.")?[n,n.replace("_ht.","_th.")]:[n]);if(names.length)await owner("/storage/v1/object/images",{method:"DELETE",body:{prefixes:names}}).catch(()=>{})}
    /* لو ملف 2-new-features.sql لسه متشغلش، المتجر يشتغل عادي */
    const status=async t=>{try{return await send("/rest/v1/rpc/shop_status",{method:"POST",body:{p_shop_slug:SLUG},token:t})||{active:true}}catch(e){if(e.status===404)return {active:true};throw e}};
    const settings=async()=>{const sid=await shopId(),r=await owner("/rest/v1/settings?shop_id=eq."+sid+"&select=data");return r[0]?.data||{}};
    const must=async p=>{const r=await p;if(!r?.length)throw Error("مفيش صلاحية، أو اشتراك المتجر انتهى");return r};
    const view=(c,admin)=>{const {s,p,st={active:true}}=c;return {status:st,settings:normalizeSettings(s),products:p.map(x=>normalizeProduct({...x.data,id:x.id})).filter(x=>admin||!x.hidden)}};
    return {mode:"remote",
      async load(admin,fresh){
        let c=null;if(admin)dropCache();else if(!fresh)try{c=JSON.parse(localStorage.getItem(CACHE))}catch{}
        if(c&&Date.now()-c.t<TTL)SHOP={id:c.id};
        else{
          if(admin){const sid=await shopId(),[st,s,p]=await Promise.all([status(await token()),settings(),owner("/rest/v1/products?shop_id=eq."+sid+"&select=id,data&order=created_at.desc&limit=1000")]);c={t:Date.now(),id:sid,s,p,st}}
          else{const r=await send("/rest/v1/rpc/shop_public",{method:"POST",body:{p_slug:SLUG}});if(!r)throw Error("المتجر غير موجود");SHOP={id:r.id};c={t:Date.now(),id:r.id,s:r.settings,p:r.products,st:{active:r.active}};if(r.active)try{localStorage.setItem(CACHE,JSON.stringify(c))}catch{}}}
        return view(c,admin)},
      cached(){try{return view(JSON.parse(localStorage.getItem(CACHE)),false)}catch{return null}},
      async hasAccount(){return true},
      async isLoggedIn(){const t=await token();if(!t)return false;const ok=await send("/rest/v1/rpc/is_shop_admin",{method:"POST",body:{p_shop_id:await shopId()},token:t});if(ok!==true)write(null);return ok===true},
      async login(email,password){const s=await send("/auth/v1/token?grant_type=password",{method:"POST",body:{email,password}});const sid=await shopId();const ok=await send("/rest/v1/rpc/is_shop_admin",{method:"POST",body:{p_shop_id:sid},token:s.access_token});if(ok!==true)throw Error("الحساب غير مخصص لإدارة هذا المتجر");write(s)},
      async logout(){try{const t=await token();if(t)await send("/auth/v1/logout?scope=local",{method:"POST",token:t})}catch{}write(null)},
      async changePassword(password){await owner("/auth/v1/user",{method:"PUT",body:{password}});await owner("/auth/v1/logout?scope=others",{method:"POST"}).catch(()=>{})},
      async saveSettings(v){const sid=await shopId(),old=await settings(),next={...v,logo:await upload(v.logo),heroImage:await upload(v.heroImage)};await must(owner("/rest/v1/settings",{method:"POST",body:{shop_id:sid,data:next},headers:{Prefer:"resolution=merge-duplicates,return=representation"}}));await removeImages([old.logo,old.heroImage].filter(x=>x!==next.logo&&x!==next.heroImage));return next},
      async saveProduct(p){const sid=await shopId(),old=p.id?(await owner("/rest/v1/products?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(p.id)+"&select=data"))[0]?.data:null;const {base,...q}=p;
        /* الكميات اللي صاحب المتجر ملمسهاش تفضل زي ما هي في السيرفر (ممكن يكون اتباع منها) */
        if(hasVariants(q)){if(old&&base){for(const k in q.variants)if(k in (base.variants||{})&&q.variants[k]===base.variants[k]&&old.variants?.[k]!==undefined)q.variants[k]=old.variants[k]}
          q.stock=Object.values(q.variants).reduce((a,n)=>a+n,0);q.soldOut=q.stock<=0}
        else if(old&&base&&!hasVariants(base)&&q.stock===base.stock){q.stock=old.stock??"";if(q.soldOut===base.soldOut)q.soldOut=!!old.soldOut}const imgs=[];for(const x of p.images)imgs.push(await upload(x,true));const n={...q,id:q.id||newId("p"),images:imgs};const {id,...data}=n;try{await must(owner("/rest/v1/products",{method:"POST",body:{shop_id:sid,id,data},headers:{Prefer:"resolution=merge-duplicates,return=representation"}}))}catch(e){if(e.status)await removeImages(imgs.filter((x,i)=>x!==p.images[i]));throw e}await removeImages((old?.images||[]).filter(x=>!imgs.includes(x)));return n},
      async deleteProduct(p){const sid=await shopId();await must(owner("/rest/v1/products?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(p.id),{method:"DELETE",headers:{Prefer:"return=representation"}}));await removeImages(p.images)},
      async createOrder(items,customer){return send("/rest/v1/rpc/create_order",{method:"POST",body:{p_shop_slug:SLUG,p_items:items,p_customer:customer}}).then(r=>{if(r?.error)throw Object.assign(Error(r.error),{rejected:true});return r}).catch(e=>{if(e.status>=400&&e.status<500)e.rejected=true;throw e}).finally(dropCache)},
      async reviews(pid){return send("/rest/v1/rpc/product_reviews",{method:"POST",body:{p_shop_slug:SLUG,p_product:pid}})},
      async addReview(pid,no,mobile,stars,comment){return send("/rest/v1/rpc/add_review",{method:"POST",body:{p_shop_slug:SLUG,p_product:pid,p_no:no,p_mobile:mobile,p_stars:stars,p_comment:comment}})},
      async listReviews(){const sid=await shopId();return owner("/rest/v1/reviews?shop_id=eq."+sid+"&select=id,product_id,name,stars,comment&order=created_at.desc&limit=200")},
      async deleteReview(id){const sid=await shopId();await must(owner("/rest/v1/reviews?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(id),{method:"DELETE",headers:{Prefer:"return=representation"}}))},
      async backup(){const sid=await shopId(),all=async(table,order)=>{const out=[];for(;;){const r=await owner(`/rest/v1/${table}?shop_id=eq.${sid}&select=*&order=${order}&limit=500&offset=${out.length}`);out.push(...r);if(r.length<500)return out}};
        return {date:new Date().toISOString(),shop:SLUG,settings:await settings(),private:await this.getPrivate(),products:await all("products","id"),orders:await all("orders","id"),reviews:await all("reviews","id")}},
      async getPrivate(){const sid=await shopId(),r=await owner("/rest/v1/shop_private?shop_id=eq."+sid+"&select=notify_phone,notify_key,coupons");return r[0]||{notify_phone:"",notify_key:"",coupons:""}},
      async savePrivate(v){const sid=await shopId();await must(owner("/rest/v1/shop_private",{method:"POST",body:{shop_id:sid,...v},headers:{Prefer:"resolution=merge-duplicates,return=representation"}}))},
      async testNotify(){return owner("/rest/v1/rpc/test_notify",{method:"POST",body:{p_shop_id:await shopId()}})},
      async requestStock(pid,want,mobile){return send("/rest/v1/rpc/request_stock",{method:"POST",body:{p_shop_slug:SLUG,p_product:pid,p_want:want,p_mobile:mobile}})},
      async listRequests(){return owner("/rest/v1/stock_requests?shop_id=eq."+await shopId()+"&select=product_id,want,mobile&order=created_at.desc&limit=200")},
      async deleteRequest(w){const sid=await shopId(),e=encodeURIComponent;await must(owner(`/rest/v1/stock_requests?shop_id=eq.${sid}&product_id=eq.${e(w.product_id)}&want=eq.${e(w.want)}&mobile=eq.${e(w.mobile)}`,{method:"DELETE",headers:{Prefer:"return=representation"}}))},
      async recover(email){return send("/auth/v1/recover?redirect_to="+encodeURIComponent(location.href.split("#")[0]),{method:"POST",body:{email}})},
      async resetPassword(token,password){return send("/auth/v1/user",{method:"PUT",body:{password},token})},
      async latestOrder(){return owner("/rest/v1/orders?shop_id=eq."+await shopId()+"&select=id&order=created_at.desc&limit=1")},
      async report(){return owner("/rest/v1/rpc/sales_report",{method:"POST",body:{p_shop_id:await shopId()}})},
      async checkCoupon(code){return send("/rest/v1/rpc/check_coupon",{method:"POST",body:{p_shop_slug:SLUG,p_code:code}})},
      async trackOrder(no,mobile){return send("/rest/v1/rpc/track_order",{method:"POST",body:{p_shop_slug:SLUG,p_no:no,p_mobile:mobile}})},
      async listOrders(){const sid=await shopId(),r=await owner("/rest/v1/orders?shop_id=eq."+sid+"&select=*&order=created_at.desc&limit=300");return r.map(x=>({id:x.id,no:x.order_no,createdAt:x.created_at,status:x.status,customer:x.customer,items:x.items,sub:Number(x.sub),fee:x.fee===null?null:Number(x.fee),total:Number(x.total),discount:Number(x.discount||0),coupon:x.coupon||"",stockHeld:x.stock_held}))},
      async setOrderStatus(id,status){const sid=await shopId();await must(owner("/rest/v1/orders?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(id),{method:"PATCH",body:{status},headers:{Prefer:"return=representation"}}))},
      async deleteOrder(id){const sid=await shopId();await must(owner("/rest/v1/orders?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(id),{method:"DELETE",headers:{Prefer:"return=representation"}}))}
    };
  }
  return URL_&&KEY?(SLUG?remote():{mode:"remote",load:async()=>{throw Error("رابط المتجر ناقص: أضف ?shop=slug")},hasAccount:async()=>true,isLoggedIn:async()=>false,login:async()=>{throw Error("رابط المتجر ناقص: أضف ?shop=اسم-المحل")}}):local();
})();
