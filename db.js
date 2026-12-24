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
  function local(){let state={settings:{},products:SAMPLES,orders:[],pass:""};
    const hash=async t=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(t)))].map(b=>b.toString(16).padStart(2,"0")).join("");
    return {mode:"local",async load(admin){return {settings:normalizeSettings(state.settings),products:state.products.filter(p=>admin||(!p.hidden&&!p.soldOut))}},
      async hasAccount(){return !!state.pass},async isLoggedIn(){return sessionStorage.getItem("shop_session")===state.pass&&!!state.pass},
      async register(p){state.pass=await hash(p);sessionStorage.setItem("shop_session",state.pass)},
      async login(_,p){if(await hash(p)!==state.pass)throw Error("كلمة السر غير صحيحة");sessionStorage.setItem("shop_session",state.pass)},
      async logout(){sessionStorage.removeItem("shop_session")},async changePassword(p){await this.register(p)},
      async saveSettings(s){state.settings=s;return s},async saveProduct(p){delete p.base;p.id||=newId("p");let i=state.products.findIndex(x=>x.id===p.id);if(i<0)state.products.unshift(p);else state.products[i]=p;return p},
      async deleteProduct(p){state.products=state.products.filter(x=>x.id!==p.id)},
      async createOrder(items,c){const rows=items.map(x=>({...x,...state.products.find(p=>p.id===x.id)}));const o={id:newId("o"),no:1001+state.orders.length,createdAt:new Date().toISOString(),status:"new",customer:c,items:rows,...orderTotals(rows,state.settings,c.gov)};state.orders.unshift(o);return o},
      async listOrders(){return state.orders},async setOrderStatus(id,status){state.orders=state.orders.map(o=>o.id===id?{...o,status}:o)},async deleteOrder(id){state.orders=state.orders.filter(o=>o.id!==id)}};
  }
  function remote(){
    const SESSION="sasa_auth_"+SLUG;
    const read=()=>{try{return JSON.parse(localStorage.getItem(SESSION))}catch{return null}};
    const write=s=>s?localStorage.setItem(SESSION,JSON.stringify({access:s.access_token,refresh:s.refresh_token,until:Date.now()+(s.expires_in-60)*1000})):localStorage.removeItem(SESSION);
    async function send(path,{method="GET",body,token,headers={}}={}){
      const h={apikey:KEY,...headers};if(token)h.Authorization="Bearer "+token;
      if(body!==undefined&&!(body instanceof Blob)){h["Content-Type"]="application/json";body=JSON.stringify(body)}
      const r=await fetch(URL_+path,{method,headers:h,body,cache:"no-store"});const t=await r.text();let j;try{j=JSON.parse(t)}catch{}
      if(!r.ok)throw Object.assign(Error(j?.message||j?.msg||"خطأ اتصال "+r.status),{status:r.status,code:j?.code});return j;
    }
    async function token(){const s=read();if(!s)return null;if(Date.now()<s.until)return s.access;
      try{const n=await send("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:{refresh_token:s.refresh}});write(n);return n.access_token}catch(e){write(null);return null}}
    async function owner(path,opts={}){const t=await token();if(!t)throw Error("سجّل الدخول من جديد");return send(path,{...opts,token:t})}
    async function shop(){if(!SLUG)throw Error("رابط المتجر ناقص. أضف ?shop=اسم-المتجر");const rows=await send("/rest/v1/shops?slug=eq."+encodeURIComponent(SLUG)+"&select=id,slug");if(!rows.length)throw Error("المتجر غير موجود");return rows[0]}
    let SHOP=null;const shopId=async()=> (SHOP ||= await shop()).id;
    const prefix=async()=>`${URL_}/storage/v1/object/public/images/${await shopId()}/`;
    async function upload(src){if(!src?.startsWith("data:"))return src;const b=await(await fetch(src)).blob(),name=`${await shopId()}/${newId("img")}.${b.type==="image/png"?"png":"jpg"}`;await owner("/storage/v1/object/images/"+name,{method:"POST",body:b,headers:{"Content-Type":b.type}});return URL_+"/storage/v1/object/public/images/"+name}
    async function removeImages(urls){const pre=await prefix(),names=urls.filter(x=>x?.startsWith(pre)).map(x=>x.slice(pre.length));if(names.length)await owner("/storage/v1/object/images",{method:"DELETE",body:{prefixes:names}}).catch(()=>{})}
    const settings=async()=>{const sid=await shopId(),r=await send("/rest/v1/settings?shop_id=eq."+sid+"&select=data");return r[0]?.data||{}};
    const must=async p=>{const r=await p;if(!r?.length)throw Error("مفيش صلاحية للمتجر ده");return r};
    return {mode:"remote",
      async load(admin){const sid=await shopId(),[s,p]=await Promise.all([settings(),send("/rest/v1/products?shop_id=eq."+sid+"&select=id,data&order=created_at.desc&limit=1000")]);return {settings:normalizeSettings(s),products:p.map(x=>normalizeProduct({...x.data,id:x.id})).filter(x=>admin||(!x.hidden&&!x.soldOut))}},
      async hasAccount(){return true},
      async isLoggedIn(){const t=await token();if(!t)return false;const ok=await send("/rest/v1/rpc/is_shop_admin",{method:"POST",body:{p_shop_id:await shopId()},token:t});if(ok!==true)write(null);return ok===true},
      async login(email,password){const s=await send("/auth/v1/token?grant_type=password",{method:"POST",body:{email,password}});const sid=await shopId();const ok=await send("/rest/v1/rpc/is_shop_admin",{method:"POST",body:{p_shop_id:sid},token:s.access_token});if(ok!==true)throw Error("الحساب غير مخصص لإدارة هذا المتجر");write(s)},
      async logout(){write(null)},async changePassword(password){await owner("/auth/v1/user",{method:"PUT",body:{password}})},
      async saveSettings(v){const sid=await shopId(),old=await settings(),next={...v,logo:await upload(v.logo),heroImage:await upload(v.heroImage)};await must(owner("/rest/v1/settings",{method:"POST",body:{shop_id:sid,data:next},headers:{Prefer:"resolution=merge-duplicates,return=representation"}}));await removeImages([old.logo,old.heroImage].filter(x=>x!==next.logo&&x!==next.heroImage));return next},
      async saveProduct(p){const sid=await shopId(),old=p.id?(await owner("/rest/v1/products?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(p.id)+"&select=data"))[0]?.data:null;const {base,...q}=p;if(old&&base&&q.stock===base.stock){q.stock=old.stock??"";if(q.soldOut===base.soldOut)q.soldOut=!!old.soldOut}const imgs=[];for(const x of p.images)imgs.push(await upload(x));const n={...q,id:q.id||newId("p"),images:imgs};const {id,...data}=n;await must(owner("/rest/v1/products",{method:"POST",body:{shop_id:sid,id,data},headers:{Prefer:"resolution=merge-duplicates,return=representation"}}));await removeImages((old?.images||[]).filter(x=>!imgs.includes(x)));return n},
      async deleteProduct(p){const sid=await shopId();await must(owner("/rest/v1/products?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(p.id),{method:"DELETE",headers:{Prefer:"return=representation"}}));await removeImages(p.images)},
      async createOrder(items,customer){return send("/rest/v1/rpc/create_order",{method:"POST",body:{p_shop_slug:SLUG,p_items:items,p_customer:customer}}).catch(e=>{if(e.status>=400&&e.status<500)e.rejected=true;throw e})},
      async uploadProof(no,mobile,image){return send("/rest/v1/rpc/upload_proof",{method:"POST",body:{p_shop_slug:SLUG,p_no:no,p_mobile:mobile,p_image:image}})},
      async reviews(pid){return send("/rest/v1/rpc/product_reviews",{method:"POST",body:{p_shop_slug:SLUG,p_product:pid}})},
      async addReview(pid,no,mobile,stars,comment){return send("/rest/v1/rpc/add_review",{method:"POST",body:{p_shop_slug:SLUG,p_product:pid,p_no:no,p_mobile:mobile,p_stars:stars,p_comment:comment}})},
      async proofIds(){const sid=await shopId();return (await owner("/rest/v1/order_proofs?shop_id=eq."+sid+"&select=order_id&order=created_at.desc&limit=1000")).map(x=>x.order_id)},
      async proof(id){const sid=await shopId();return (await owner("/rest/v1/order_proofs?shop_id=eq."+sid+"&order_id=eq."+encodeURIComponent(id)+"&select=data"))[0]?.data},
      async listReviews(){const sid=await shopId();return owner("/rest/v1/reviews?shop_id=eq."+sid+"&select=id,product_id,name,stars,comment&order=created_at.desc&limit=200")},
      async deleteReview(id){const sid=await shopId();await must(owner("/rest/v1/reviews?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(id),{method:"DELETE",headers:{Prefer:"return=representation"}}))},
      async backup(){const sid=await shopId(),all=async(table,order)=>{const out=[];for(;;){const r=await owner(`/rest/v1/${table}?shop_id=eq.${sid}&select=*&order=${order}&limit=500&offset=${out.length}`);out.push(...r);if(r.length<500)return out}};
        return {date:new Date().toISOString(),shop:SLUG,settings:await settings(),private:await this.getPrivate(),products:await all("products","id"),orders:await all("orders","id"),reviews:await all("reviews","id")}},
      async getPrivate(){const sid=await shopId(),r=await owner("/rest/v1/shop_private?shop_id=eq."+sid+"&select=notify_phone,notify_key,coupons");return r[0]||{notify_phone:"",notify_key:"",coupons:""}},
      async savePrivate(v){const sid=await shopId();await must(owner("/rest/v1/shop_private",{method:"POST",body:{shop_id:sid,...v},headers:{Prefer:"resolution=merge-duplicates,return=representation"}}))},
      async testNotify(){return owner("/rest/v1/rpc/test_notify",{method:"POST",body:{p_shop_id:await shopId()}})},
      async report(){return owner("/rest/v1/rpc/sales_report",{method:"POST",body:{p_shop_id:await shopId()}})},
      async checkCoupon(code){return send("/rest/v1/rpc/check_coupon",{method:"POST",body:{p_shop_slug:SLUG,p_code:code}})},
      async trackOrder(no,mobile){return send("/rest/v1/rpc/track_order",{method:"POST",body:{p_shop_slug:SLUG,p_no:no,p_mobile:mobile}})},
      async listOrders(){const sid=await shopId(),r=await owner("/rest/v1/orders?shop_id=eq."+sid+"&select=*&order=created_at.desc&limit=300");return r.map(x=>({id:x.id,no:x.order_no,createdAt:x.created_at,status:x.status,customer:x.customer,items:x.items,sub:Number(x.sub),fee:x.fee===null?null:Number(x.fee),total:Number(x.total),discount:Number(x.discount||0),coupon:x.coupon||""}))},
      async setOrderStatus(id,status){const sid=await shopId();await must(owner("/rest/v1/orders?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(id),{method:"PATCH",body:{status},headers:{Prefer:"return=representation"}}))},
      async deleteOrder(id){const sid=await shopId();await must(owner("/rest/v1/orders?shop_id=eq."+sid+"&id=eq."+encodeURIComponent(id),{method:"DELETE",headers:{Prefer:"return=representation"}}))}
    };
  }
  return URL_&&KEY?(SLUG?remote():{mode:"remote",load:async()=>{throw Error("رابط المتجر ناقص: أضف ?shop=slug")},hasAccount:async()=>true,isLoggedIn:async()=>false,login:async()=>{throw Error("رابط المتجر ناقص: أضف ?shop=اسم-المحل")}}):local();
})();
