"use strict";
const SHOP_KEY = (new URLSearchParams(location.search).get("shop") || "").toLowerCase();
const CART_KEY = "shop_cart:" + SHOP_KEY, CUSTOMER_KEY = "shop_customer:" + SHOP_KEY, FAV_KEY = "shop_favs:" + SHOP_KEY;
const SAVED_FIELDS = ["name", "mobile", "gov", "address"];
const PAY = { cod: "الدفع عند الاستلام", card: "فيزا", vodafone: "فودافون كاش", transfer: "إنستاباي / محفظة", deposit: "عربون والباقي عند الاستلام" };
const TRACK = { new: "استلمنا طلبك ومستني التأكيد", confirmed: "تم التأكيد", shipped: "في الشحن", done: "تم التسليم", cancelled: "ملغي" };
const PAGE = 24, SEEN_KEY = "shop_seen:" + SHOP_KEY, REQ_KEY = "shop_req:" + SHOP_KEY;
let lastReq = null;
function renderSeen() {
  const items = readList(SEEN_KEY).map(id => findProduct(id)).filter(Boolean);
  $("#seen").innerHTML = items.map(card).join("");
  $("#seenSection").classList.toggle("hidden", items.length < 2);
}
let coupon = null, data, cart = [], favs = [], category = "الكل", favOnly = false, sending = false, buyNow = null, shown = PAGE;
/* buyNow = شراء مباشر من غير ما يلمس الحقيبة */
const bagRows = () => buyNow ? [buyNow] : cart;

const readStore = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
const readList = key => { const v = readStore(key, []); return Array.isArray(v) ? v.filter(Boolean) : []; };
const writeStore = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const findProduct = id => data.products.find(p => p.id === id);
const picture = (p, lazy = true) => p.images[0] ? `<img src="${esc(thumbOf(p.images[0]))}" alt="${esc(p.name)}"${lazy ? ' loading="lazy"' : ""} decoding="async">` : art(p.category);
const onSale = p => p.oldPrice > p.price;
const discountOf = p => Math.round((1 - p.price / p.oldPrice) * 100);
const priceHtml = p => `<b>${money(p.price)}</b>${onSale(p) ? ` <s>${money(p.oldPrice)}</s>` : ""}`;
/* أقصى كمية مسموحة للمنتج الواحد: ١٠ أو المتاح في المخزون */
const stockOf = (p, size, color) => hasVariants(p) ? p.variants[variantKey(size, color)] || 0 : p.stock === "" ? 10 : p.stock;
const maxQty = (p, size, color) => Math.min(10, stockOf(p, size, color));
/* كام قطعة كمان ينفع تتضاف: حد ١٠ للمنتج كله + المتاح من المقاس واللون */
function roomFor(p, size, color, rows) {
  const same = rows.filter(x => x.id === p.id);
  const variant = same.filter(x => !hasVariants(p) || (x.size === size && x.color === color)).reduce((a, x) => a + x.qty, 0);
  return Math.max(0, Math.min(10 - same.reduce((a, x) => a + x.qty, 0), stockOf(p, size, color) - variant));
}
const heartIcon = '<svg viewBox="0 0 24 24"><path d="M12 20s-8-4.9-8-10.8A4.4 4.4 0 0 1 12 6.7a4.4 4.4 0 0 1 8 2.5C20 15.1 12 20 12 20z"/></svg>';

/* الصور تظهر بنعومة أول ما تحمل */
const imageReady = e => { if (e.target.tagName === "IMG") e.target.classList.add("loaded"); };
document.addEventListener("load", imageReady, true);
document.addEventListener("error", e => {
  const img = e.target;
  /* لو المصغرة مش موجودة نعرض الكبيرة */
  if (img.tagName === "IMG" && img.src.includes("_th.")) img.src = img.src.replace("_th.", "_ht.");
  else imageReady(e);
}, true);

let pixelsOn = false;
const addScript = src => document.head.append(Object.assign(document.createElement("script"), { async: true, src }));
function startPixels(s) {
  if (pixelsOn) return;
  pixelsOn = true;
  if (/^\d+$/.test(s.fbPixel)) {
    const f = window.fbq = function () { f.callMethod ? f.callMethod.apply(f, arguments) : f.queue.push(arguments); };
    f.queue = []; f.loaded = true; f.version = "2.0";
    addScript("https://connect.facebook.net/en_US/fbevents.js");
    f("init", s.fbPixel); f("track", "PageView");
  }
  if (/^[A-Z0-9]+$/i.test(s.ttPixel)) {
    const id = s.ttPixel, src = "https://analytics.tiktok.com/i18n/pixel/events.js", q = window.ttq = [];
    window.TiktokAnalyticsObject = "ttq";
    q.track = (...a) => q.push(["track", ...a]); q.page = () => q.push(["page"]);
    q._i = { [id]: Object.assign([], { _u: src }) }; q._t = { [id]: Date.now() }; q._o = { [id]: {} };
    addScript(`${src}?sdkid=${id}&lib=ttq`); q.page();
  }
}
const pixel = (fb, tt, value) => {
  const data = value === undefined ? {} : { value, currency: "EGP" };
  window.fbq?.("track", fb, data); window.ttq?.track(tt, data);
};

function applySettings() {
  const s = data.settings;
  applyBrand(s);
  renderPay();
  document.title = s.name || DEFAULT_NAME;
  $('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue("--paper").trim() || "#ffffff";
  $("#announcement").textContent = s.announcement;
  $("#announcement").classList.toggle("hidden", !s.announcement);
  $("#heroTitle").textContent = s.heroTitle;
  $(".eyebrow").textContent = s.eyebrow;
  $("#benefit").textContent = s.benefit;
  $("#contact h2").textContent = s.helpTitle;
  $("#contact p").textContent = s.helpText;
  startPixels(s);
  if (s.logo) $('link[rel="icon"]').href = s.logo;
  $(".foot-bottom")?.remove();
  $(".pay-chips")?.remove();
  $("footer").insertAdjacentHTML("beforeend", `<div class="pay-chips">${payMethods(s).map(k => `<span>${PAY[k]}</span>`).join("")}</div>`);
  $("footer").insertAdjacentHTML("beforeend", `<p class="foot-bottom">© ${new Date().getFullYear()} ${esc(s.name || DEFAULT_NAME)}. جميع الحقوق محفوظة.</p>`);
  $(".wa-float")?.remove();
  if (waNumber(s.phone)) document.body.insertAdjacentHTML("beforeend", `<a class="wa-float" href="https://wa.me/${waNumber(s.phone)}" target="_blank" rel="noopener" aria-label="تواصل على واتساب"><svg viewBox="0 0 24 24"><path d="M4 20l1.3-4A8 8 0 1 1 8 18.700z"/></svg></a>`);
  $("#heroText").textContent = s.heroText;
  $("#home").classList.toggle("has-image", !!s.heroImage);
  $("#heroArt").innerHTML = s.heroImage
    ? `<img src="${esc(s.heroImage)}" alt="" decoding="async">`
    : s.categories.slice(0, 3).map(c => `<a class="arch" href="#products" data-cat="${esc(c)}">${art(c)}<span>${esc(c)}</span></a>`).join("");

  if (category !== "الكل" && !s.categories.includes(category)) category = "الكل";
  const catLink = c => `<a href="#products" data-cat="${esc(c)}">${esc(c)}</a>`;
  $("#mainNav").innerHTML = ["الكل", ...s.categories].map(c => `<a href="#products" data-cat="${esc(c)}"${c === category ? ' class="active"' : ""}>${c === "الكل" ? "كل المنتجات" : esc(c)}</a>`).join("");
  $("#menuLinks").innerHTML = catLink("الكل").replace(">الكل<", ">كل المنتجات<") + s.categories.map(catLink).join("") + `<hr><a href="#track">تتبع طلبك</a><a href="#contact">تواصل معنا</a>`;
  $("#footCats").innerHTML = s.categories.slice(0, 6).map(catLink).join("");
  $("#filters").innerHTML = ["الكل", ...s.categories].map(c => `<button class="filter${c === category ? " active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("");
  $("#cats").innerHTML = s.categories.map(c => {
    const p = data.products.find(x => x.category === c && x.images[0]);
    return `<a href="#products" data-cat="${esc(c)}"><span>${p ? `<img src="${esc(thumbOf(p.images[0]))}" alt="" loading="lazy">` : art(c)}</span>${esc(c)}</a>`;
  }).join("");
  $("#deliveryNote").textContent = Number(s.freeOver) > 0 ? `مجاني للطلبات من ${money(s.freeOver)}` : "نأكد معك التفاصيل";
  $("#contact").classList.toggle("hidden", !waNumber(s.phone));

  const info = [["العنوان", s.address], ["مواعيد العمل", s.hours], ["الاستبدال والاسترجاع", s.policy]].filter(x => x[1]);
  $("#info").innerHTML = info.map(([t, v]) => `<div><h3>${t}</h3><p>${esc(v)}</p></div>`).join("");
  $("#info").classList.toggle("hidden", !info.length);
  $("#social").innerHTML = [["فيسبوك", s.facebook], ["إنستجرام", s.instagram], ["تيك توك", s.tiktok]]
    .filter(x => safeLink(x[1])).map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${t}</a>`).join("");
}

const depositReady = s => !!(depositAmount(s, Infinity) && (s.depositWallet || s.depositInsta || /^https:\/\//i.test(s.depositLink)));
const payMethods = s => {
  const m = [];
  if (s.vodafoneCash) m.push("vodafone");
  if (/^https:\/\//i.test(s.cardLink)) m.push("card");
  if (s.transferInfo) m.push("transfer");
  if (depositReady(s)) m.push("deposit");
  if (s.cod === "on" || !m.length) m.unshift("cod");
  return m;
};
function renderPay() {
  const s = data.settings, list = payMethods(s);
  const old = $("#payMethods input:checked")?.value, pick = list.includes(old) ? old : list[0];
  $("#payMethods").innerHTML = list.map(k => `<label class="pay"><input type="radio" name="payment" value="${k}"${k === pick ? " checked" : ""}><span>${PAY[k]}</span></label>`).join("");
  updatePay();
}
function updatePay() {
  const pick = $("#payMethods input:checked")?.value;
  $("#orderForm").elements.payFrom.classList.toggle("hidden", pick !== "vodafone");
  $("#payHint").textContent = pick === "vodafone" ? `بعد تأكيد الطلب هتحوّل المبلغ على ${data.settings.vodafoneCash}${data.settings.proof === "off" ? "" : " وتبعت صورة التحويل على واتساب"}`
    : pick === "transfer" ? `بعد تأكيد الطلب هتحوّل المبلغ${data.settings.proof === "off" ? "" : " وتبعت صورة التحويل على واتساب"}`
    : pick === "card" ? "بعد تأكيد الطلب هتفتح صفحة الدفع الآمنة بالفيزا"
    : pick === "deposit" ? `هتحوّل نص المبلغ عربون${data.settings.proof === "off" ? "" : " وتبعت صورة التحويل على واتساب"}، والباقي عند الاستلام` : "";
}

const assurance = s => {
  const rows = [
    Number(s.freeOver) > 0 ? ["التوصيل", `مجاني للطلبات من ${money(s.freeOver)}`] : s.delivery !== "" && s.delivery != null && !s.zones ? ["التوصيل", feeText(Number(s.delivery))] : null,
    ["الدفع", payMethods(s).map(k => PAY[k]).join("، ")],
    waNumber(s.phone) ? ["المساعدة", "متاحة على واتساب"] : null
  ].filter(Boolean);
  return `<ul class="assure">${rows.map(([t, v]) => `<li><b>${t}</b> ${esc(v)}</li>`).join("")}</ul>`;
};
const stars = n => "★".repeat(Math.round(n)) + "☆".repeat(5 - Math.round(n));
/* ---------- التقييمات ---------- */
const reviewCache = new Map();
async function showReviews(pid) {
  const box = $("#reviews");
  if (!DB.reviews) return;
  let r;
  try { r = reviewCache.get(pid) || await DB.reviews(pid); reviewCache.set(pid, r); } catch { return; }
  if (!box.isConnected) return;
  box.innerHTML = `<h3>التقييمات ${r.count ? `<span class="stars">${stars(r.avg)}</span> <small>(${num(r.count)})</small>` : ""}</h3>
    ${r.list.map(x => `<div class="review"><b>${esc(x.name)}</b> <span class="stars">${stars(x.stars)}</span><p>${esc(x.comment)}</p></div>`).join("") || '<p class="muted">لسه مفيش تقييمات.</p>'}
    <details><summary>اشتريت المنتج؟ قيّمه</summary><form id="reviewForm" novalidate>
      <input name="no" inputmode="numeric" placeholder="رقم الطلب" aria-label="رقم الطلب"><input name="mobile" type="tel" placeholder="رقم الموبايل" aria-label="رقم الموبايل">
      <select name="stars" aria-label="التقييم">${[5, 4, 3, 2, 1].map(n => `<option value="${n}">${stars(n)}</option>`).join("")}</select>
      <textarea name="comment" maxlength="300" rows="2" placeholder="رأيك (اختياري)" aria-label="رأيك"></textarea>
      <button class="button dark">إرسال التقييم</button></form></details>`;
  $("#reviewForm").onsubmit = async e => {
    e.preventDefault();
    const f = e.target.elements, button = e.target.querySelector("button");
    const no = Number(latinDigits(f.no.value).replace(/\D/g, "")), mobile = localMobile(f.mobile.value);
    if (!no || !mobile) return toast("اكتب رقم الطلب ورقم الموبايل");
    button.disabled = true;
    try { await DB.addReview(pid, no, mobile, Number(f.stars.value), f.comment.value.trim()); toast("شكرًا على تقييمك"); reviewCache.delete(pid); await showReviews(pid); }
    catch (err) { toast(err.message || "تعذر الإرسال، جرّب تاني"); button.disabled = false; }
  };
}

/* ---------- قائمة المنتجات ---------- */
const card = p => {
  const tag = p.soldOut ? '<em class="out">نفد</em>' : onSale(p) ? `<em class="sale">-${num(discountOf(p))}٪</em>` : p.isNew ? "<em>جديد</em>" : "";
  const low = p.stock !== "" && p.stock > 0 && p.stock <= 3 ? `<span class="low">باقي ${num(p.stock)} بس</span>` : "";
  const fav = favs.includes(p.id);
  return `<article class="card-wrap${p.soldOut ? " out" : ""}">
    <button class="card" data-id="${p.id}">
      <span class="thumb">${picture(p)}${p.images[1] ? `<img class="alt" src="${esc(thumbOf(p.images[1]))}" alt="" loading="lazy" decoding="async">` : ""}${tag}</span>
      <span class="name">${esc(p.name)}</span><span class="price">${priceHtml(p)}</span>${low}</button>
    <button class="heart${fav ? " on" : ""}" data-fav="${p.id}" aria-label="المفضلة" aria-pressed="${fav}">${heartIcon}</button>
    ${p.soldOut ? "" : `<button class="quick" data-quick="${p.id}" aria-label="أضف للحقيبة">＋</button>`}
  </article>`;
};

function filtered() {
  const q = normalizeText($("#search").value), sort = $("#sort").value;
  const items = data.products.filter(p => (category === "الكل" || p.category === category) && (!favOnly || favs.includes(p.id)) &&
    (!q || normalizeText(`${p.name} ${p.category} ${p.description}`).includes(q)));
  if (sort === "low") items.sort((a, b) => a.price - b.price);
  else if (sort === "high") items.sort((a, b) => b.price - a.price);
  else if (sort === "sale") items.sort((a, b) => (onSale(b) ? discountOf(b) : 0) - (onSale(a) ? discountOf(a) : 0));
  items.sort((a, b) => a.soldOut - b.soldOut);
  return sort === "new" ? items.filter(p => p.isNew) : items;
}

function renderProducts(animate = false) {
  const items = filtered(), q = $("#search").value.trim();
  const grid = $("#grid");
  grid.classList.toggle("animate", animate);
  grid.innerHTML = items.slice(0, shown).map(card).join("");
  $("#gridTitle").textContent = favOnly ? "المفضلة" : q ? "نتائج البحث" : category === "الكل" ? "كل المنتجات" : category;
  $("#resultCount").textContent = `${num(items.length)} منتج`;
  $("#emptyText").textContent = favOnly && !favs.length ? "لسه مضفتش حاجة للمفضلة." : !data.products.length ? "لسه مفيش منتجات في المتجر." : "لا توجد منتجات مطابقة حاليًا.";
  $("#empty").classList.toggle("hidden", items.length > 0);
  $("#resetFilters").classList.toggle("hidden", !data.products.length || (category === "الكل" && !favOnly && !q));
  $("#loadMore").classList.toggle("hidden", items.length <= shown);
  /* وقت البحث أو المفضلة نخفي الأقسام التسويقية علشان النتائج تظهر على طول */
  document.body.classList.toggle("searching", !!q || favOnly);
}

function renderRails() {
  for (const [section, box, items] of [
    ["#dealsSection", "#deals", data.products.filter(p => onSale(p) && !p.soldOut).sort((a, b) => discountOf(b) - discountOf(a))],
    ["#freshSection", "#fresh", data.products.filter(p => p.isNew && !p.soldOut)]
  ]) {
    $(box).innerHTML = items.slice(0, 10).map(card).join("");
    $(section).classList.toggle("hidden", items.length < 2);
  }
}

const refreshList = (animate = true) => { shown = PAGE; renderProducts(animate); };

function setCategory(cat) {
  category = cat;
  if (favOnly) setFavOnly(false, false);
  $("#search").value = "";
  $$("#filters button").forEach(b => b.classList.toggle("active", b.dataset.cat === cat));
  $$("#mainNav a").forEach(a => a.classList.toggle("active", a.dataset.cat === cat));
  $("#filters .active")?.scrollIntoView({ block: "nearest", inline: "center" });
  refreshList();
}

function setFavOnly(on, render = true) {
  favOnly = on;
  $("#favFilter").classList.toggle("on", on);
  $('[data-tab="fav"]').classList.toggle("on", on);
  paintTabs();
  if (render) refreshList();
}

function paintFavs() {
  $$("[data-fav]").forEach(b => {
    const on = favs.includes(b.dataset.fav);
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", on);
  });
  const count = data.products.filter(p => favs.includes(p.id)).length;
  $$("[data-fav-count]").forEach(b => { b.textContent = num(count); b.classList.toggle("hidden", !count); });
}

function toggleFav(id) {
  favs = favs.includes(id) ? favs.filter(x => x !== id) : [...favs, id];
  writeStore(FAV_KEY, favs);
  if (favOnly) renderProducts();
  paintFavs();
  toast(favs.includes(id) ? "اتضاف للمفضلة ♥" : "اتشال من المفضلة");
}

function addToCart(p, choice) {
  const same = cart.find(x => x.id === p.id && x.size === choice.size && x.color === choice.color);
  const add = Math.min(choice.qty, roomFor(p, choice.size, choice.color, cart));
  if (add <= 0) { toast(stockOf(p, choice.size, choice.color) ? "وصلت لأقصى كمية متاحة" : "المقاس أو اللون ده خلص"); return false; }
  if (!same && cart.length >= 20) { toast("الحقيبة وصلت لأقصى عدد (٢٠ صنف)"); return false; }
  if (same) same.qty += add; else cart.push({ id: p.id, size: choice.size, color: choice.color, qty: add });
  renderCart();
  pixel("AddToCart", "AddToCart", p.price * add);
  $("#cartCount").classList.remove("bump"); void $("#cartCount").offsetWidth; $("#cartCount").classList.add("bump");
  toast(add < choice.qty ? `المتاح بس ${num(add)}، وضفناهم للحقيبة` : "اتضاف للحقيبة ✓");
  return true;
}

/* في الموبايل البحث أيقونة، والخانة بتفتح لما تدوس عليها */
function setSearchOpen(open) {
  $(".header-row").classList.toggle("search-open", open);
  $("#searchBtn").setAttribute("aria-expanded", open);
}

function paintTabs() { $('.tabbar a[href="#home"]').classList.toggle("on", !favOnly); }

/* الرئيسية: تخرج من المفضلة والبحث والقسم وتطلع لأول الصفحة */
function goHome() {
  const wasFav = history.state?.fav;
  $("#sort").value = "";
  setSearchOpen(false);
  setCategory("الكل");
  $("#filters").scrollTo({ left: 0 });
  scrollTo({ top: 0, behavior: "instant" });
  if (wasFav) history.back();
}

/* ضغطة على بطاقة أو قلب أو زر الإضافة السريعة */
function productClick(e) {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.fav) return toggleFav(b.dataset.fav);
  if (b.dataset.quick) {
    const p = findProduct(b.dataset.quick);
    if (!p) return;
    if (p.sizes.length > 1 || p.colors.length > 1) return goProduct(p.id);
    return addToCart(p, { size: p.sizes[0] || "", color: p.colors[0] || "", qty: 1 });
  }
  if (b.dataset.id) goProduct(b.dataset.id);
}

/* ---------- تفاصيل المنتج (لكل منتج رابط خاص #p=...) ---------- */
function openProduct(id) {
  const p = findProduct(id);
  if (!p) { closeAll(); return toast("المنتج غير متاح حاليًا"); }
  const chosen = { size: p.sizes.length === 1 ? p.sizes[0] : "", color: p.colors.length === 1 ? p.colors[0] : "", qty: 1 };
  const choices = (key, label, values) => values.length ? `<div class="label">${label}</div><div class="choices" data-key="${key}">
    ${values.map(v => `<button class="choice${chosen[key] === v ? " selected" : ""}" data-value="${esc(v)}">${esc(v)}</button>`).join("")}</div>` : "";
  const related = data.products.filter(x => x.category === p.category && x.id !== p.id && !x.soldOut).slice(0, 8);
  const fav = favs.includes(p.id);
  $("#detail").innerHTML = `<div class="detail${p.soldOut ? " sold" : ""}">
    <div class="gallery-col">
      <div class="gallery" id="gallery">${p.images.length ? p.images.map((src, i) => `<figure><img src="${esc(src)}" alt="${esc(p.name)}"${i ? ' loading="lazy"' : ""}></figure>`).join("") : `<figure>${art(p.category)}</figure>`}</div>
      ${p.images.length > 1 ? `<div class="thumbs">${p.images.map((src, i) => `<button data-slide="${i}"${i ? "" : ' class="on"'} aria-label="صورة ${num(i + 1)}"><img src="${esc(thumbOf(src))}" alt=""></button>`).join("")}</div>` : ""}</div>
    <div class="detail-copy">
      <p class="eyebrow">${esc(p.category)}</p><h2>${esc(p.name)}</h2>
      <div class="detail-price">${priceHtml(p)}${onSale(p) ? ` <em>وفّرت ${money(p.oldPrice - p.price)}</em>` : ""}</div>
      ${p.soldOut ? '<p class="low">المنتج نفد حاليًا</p>' : ""}
      ${p.stock !== "" && p.stock > 0 && p.stock <= 3 ? `<p class="low">باقي ${num(p.stock)} بس في المخزون</p>` : ""}
      ${choices("size", "المقاس", p.sizes)}${choices("color", "اللون", p.colors)}
      <div class="label">الكمية</div>
      <div class="stepper"><button data-step="-1" aria-label="أقل">−</button><strong id="qty">١</strong><button data-step="1" aria-label="أكتر">＋</button></div>
      <div class="buy-bar">
        <button class="button dark" id="add">اشتري دلوقتي</button>
        <button class="button" id="toCart">أضف للحقيبة</button>
      </div>
      ${assurance(data.settings)}
      <div class="detail-actions">
        <button class="link fav-btn${fav ? " on" : ""}" data-fav="${p.id}" aria-pressed="${fav}">${heartIcon} المفضلة</button>
        ${p.soldOut || Object.values(p.variants || {}).includes(0) ? '<button class="link" id="notify">بلغني لما يتوفر</button>' : ""}
        <button class="link" id="share">مشاركة المنتج ↗</button>
      </div>
      ${p.description ? `<div class="label">وصف المنتج</div><p class="desc">${esc(p.description)}</p>` : ""}
      ${data.settings.policy ? `<details class="policy"><summary>الاستبدال والاسترجاع</summary><p class="desc">${esc(data.settings.policy)}</p></details>` : ""}
    </div></div>
    <div class="reviews" id="reviews"></div>
    ${related.length ? `<div class="related"><h3>ممكن يعجبك كمان</h3><div class="rail">${related.map(card).join("")}</div></div>` : ""}`;

  const gallery = $("#gallery");
  gallery.onscroll = () => {
    const i = Math.round(Math.abs(gallery.scrollLeft) / gallery.clientWidth);
    $$("#detail .thumbs button").forEach((b, n) => b.classList.toggle("on", n === i));
  };
  $("#detail").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.closest(".related")) return productClick(e);
    if (b.dataset.fav) return toggleFav(b.dataset.fav);
    if (b.classList.contains("choice")) {
      const key = b.parentElement.dataset.key, other = key === "size" ? "color" : "size";
      chosen[key] = b.dataset.value;
      $$(".choice", b.parentElement).forEach(x => x.classList.toggle("selected", x === b));
      /* لو التركيبة دي خلصانة، الاختيار التاني يتلغي */
      if (picked() && !stockOf(p, chosen.size, chosen.color)) {
        chosen[other] = "";
        $$(`#detail [data-key="${other}"] .choice`).forEach(x => x.classList.remove("selected"));
      }
      chosen.qty = 1; $("#qty").textContent = num(1);
      paintStock();
    } else if (b.dataset.step) {
      const next = chosen.qty + Number(b.dataset.step);
      const max = picked() ? maxQty(p, chosen.size, chosen.color) : Math.min(10, p.stock === "" ? 10 : p.stock);
      if (next > max) return toast(`أقصى كمية متاحة ${num(max)}`);
      chosen.qty = Math.max(1, next);
      $("#qty").textContent = num(chosen.qty);
    } else if (b.dataset.slide) {
      gallery.children[b.dataset.slide].scrollIntoView({ behavior: "smooth", block: "nearest", inline: "start" });
    } else if (b.id === "notify") {
      if ($("#notifyForm")) return $("#notifyForm input").focus();
      b.parentElement.insertAdjacentHTML("afterend", `<form id="notifyForm" novalidate><input name="want" maxlength="80" placeholder="المقاس / اللون" aria-label="المقاس أو اللون" value="${esc([chosen.size, chosen.color].filter(Boolean).join(" - "))}"><input name="mobile" type="tel" placeholder="رقم الموبايل" aria-label="رقم الموبايل"><button class="button dark">بلغني</button></form>`);
      $("#notifyForm").onsubmit = ev => {
        ev.preventDefault();
        const f = ev.target, mobile = localMobile(f.elements.mobile.value);
        if (!/^01[0125]\d{8}$/.test(mobile)) return toast("رقم الموبايل غير صحيح");
        DB.requestStock(p.id, f.elements.want.value.trim(), mobile).then(() => { toast("هنبلغك أول ما يتوفر"); f.remove(); }, err => toast(err.message));
      };
    } else if (b.id === "share") share(p);
    else if (b.id === "add" || b.id === "toCart") {
      if (p.sizes.length && !chosen.size) return toast("اختر المقاس أولًا");
      if (p.colors.length && !chosen.color) return toast("اختر اللون أولًا");
      if (!stockOf(p, chosen.size, chosen.color)) return toast("المقاس أو اللون ده خلص");
      if (b.id === "add") {
        buyNow = { id: p.id, ...chosen };
        setStep("info");
        renderCart();
        return swapLayer("#drawer");
      }
      if (addToCart(p, chosen)) closeAll();
    }
  };
  /* المقاسات والألوان اللي خلصت تظهر مقفولة */
  const paintStock = () => {
    if (!hasVariants(p)) return;
    $$("#detail .detail-copy .choice").forEach(b => {
      const key = b.parentElement.dataset.key, v = b.dataset.value;
      const sizes = key === "size" ? [v] : chosen.size ? [chosen.size] : p.sizes.length ? p.sizes : [""];
      const colors = key === "color" ? [v] : chosen.color ? [chosen.color] : p.colors.length ? p.colors : [""];
      const out = !sizes.some(s => colors.some(c => stockOf(p, s, c) > 0));
      b.classList.toggle("out", out);
      b.setAttribute("aria-disabled", out);
    });
  };
  const picked = () => (!p.sizes.length || chosen.size) && (!p.colors.length || chosen.color);
  paintStock();
  writeStore(SEEN_KEY, [p.id, ...readList(SEEN_KEY).filter(x => x !== p.id)].slice(0, 8));
  renderSeen();
  showLayer("#modal");
  $("#modal").scrollTop = 0;
  showReviews(p.id);
  pixel("ViewContent", "ViewContent", p.price);
}

async function share(p) {
  const url = location.href.split("#")[0] + "#p=" + p.id;
  try {
    if (navigator.share) await navigator.share({ title: p.name, url });
    else { await navigator.clipboard.writeText(url); toast("تم نسخ رابط المنتج"); }
  } catch {}
}

/* ---------- الحقيبة والطلب ---------- */
const feeText = fee => fee === null ? "يتحدد عند التأكيد" : fee === 0 ? "مجاني" : money(fee);
const totals = () => orderTotals(bagRows().map(x => ({ price: findProduct(x.id).price, qty: x.qty })), data.settings, $("#orderForm").elements.gov.value);

/* خطوتين زي المتاجر الكبيرة: الحقيبة، وبعدها بيانات التوصيل */
function setStep(step) { $("#drawer").dataset.step = step; }

function renderCart() {
  const used = [];
  const valid = x => {
    const p = findProduct(x.id);
    if (!p || p.soldOut || (p.sizes.length && !p.sizes.includes(x.size)) || (p.colors.length && !p.colors.includes(x.color))) return false;
    x.qty = Math.min(Math.floor(Number(x.qty)) || 0, roomFor(p, x.size, x.color, used));
    if (x.qty > 0) used.push(x);
    return x.qty > 0;
  };
  cart = cart.filter(valid);
  if (buyNow) { used.length = 0; if (!valid(buyNow)) buyNow = null; }
  const rows = bagRows();
  if (!rows.length) setStep("bag");
  const info = $("#drawer").dataset.step === "info";
  $("#drawer").classList.toggle("direct", !!buyNow);
  $("#drawerTitle").textContent = buyNow ? "شراء مباشر" : info ? "بيانات الطلب" : "حقيبة المشتريات";
  $("#stepBack").classList.toggle("hidden", !info || !!buyNow);
  if (data.status?.active !== false) writeStore(CART_KEY, cart);
  const count = cart.reduce((a, x) => a + x.qty, 0);
  $("#cartCount").textContent = num(count);
  $("#cartCount").classList.toggle("hidden", !count);
  $("#tabCount").textContent = num(count);
  $("#tabCount").classList.toggle("hidden", !count);
  $("#cartItems").innerHTML = rows.length ? rows.map((x, i) => {
    const p = findProduct(x.id);
    return `<div class="row"><span class="row-img">${picture(p)}</span>
      <div><h4>${esc(p.name)}</h4><p>${[x.size, x.color].filter(Boolean).map(esc).join(" · ")}</p><p class="row-price">${money(p.price * x.qty)}</p>
      <div class="stepper small"><button data-i="${i}" data-d="-1" aria-label="أقل">−</button><strong>${num(x.qty)}</strong><button data-i="${i}" data-d="1" aria-label="أكتر">＋</button></div></div>
      <button class="remove" data-remove="${i}" aria-label="حذف">×</button></div>`;
  }).join("") : '<div class="empty"><p>الحقيبة فارغة.</p><button class="button dark" data-shop>ابدأ التسوق</button></div>';
  $(".drawer-foot").classList.toggle("hidden", !rows.length);
  const t = totals();
  $("#subTotal").textContent = money(t.sub);
  $("#delivery").textContent = !info && !$("#orderForm").elements.gov.value && data.settings.zones && t.fee !== 0 ? "حسب المحافظة" : feeText(t.fee);
  const off = rows.length && coupon ? Math.round(t.sub * coupon.percent / 100) : 0;
  $("#discountLine").classList.toggle("hidden", !off);
  $("#discount").textContent = "- " + money(off);
  $("#total").textContent = money(rows.length ? t.total - off : 0);
  if (!sending) $("#checkout").textContent = info ? "تأكيد الطلب" : "إتمام الطلب";

  const free = Number(data.settings.freeOver);
  $("#shipBar").classList.toggle("hidden", !(free > 0 && rows.length));
  if (free > 0) {
    $("#shipText").textContent = t.sub >= free ? "مبروك! التوصيل مجاني 🎉" : `ناقصك ${money(free - t.sub)} وتاخد التوصيل مجاني`;
    $("#shipFill").style.width = Math.min(100, t.sub / free * 100) + "%";
  }
}

const waUrl = message => {
  const phone = waNumber(data.settings.phone);
  return phone ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : "";
};

async function checkout() {
  if (sending) return;
  if (!bagRows().length) return toast("الحقيبة فارغة");
  if ($("#drawer").dataset.step !== "info") {
    setStep("info");
    renderCart();
    $(".drawer-body").scrollTop = 0;
    return;
  }
  const form = $("#orderForm");
  const c = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v.trim()]));
  c.mobile = localMobile(c.mobile);
  const fail = (field, msg) => {
    clearError();
    const el = form.elements[field];
    el.classList.add("bad");
    el.insertAdjacentHTML("afterend", `<small class="field-error">${msg}</small>`);
    el.focus({ preventScroll: true }); el.scrollIntoView({ block: "center", behavior: "smooth" }); toast(msg);
  };
  clearError();
  if (c.name.length < 2) return fail("name", "اكتب الاسم");
  if (!/^01[0125]\d{8}$/.test(c.mobile)) return fail("mobile", "اكتب رقم موبايل صحيح (١١ رقم)");
  if (!c.gov) return fail("gov", "اختار المحافظة");
  if (c.address.length < 5) return fail("address", "اكتب العنوان بالتفصيل");
  c.payFrom = localMobile(c.payFrom) || c.mobile; // فاضي = نفس رقم الموبايل
  if (c.payment === "vodafone" && !/^01[0125]\d{8}$/.test(c.payFrom)) return fail("payFrom", "رقم المحفظة لازم ١١ رقم، أو سيبه فاضي");

  c.coupon = latinDigits(c.coupon || "").toUpperCase();
  const direct = !!buyNow;
  const items = bagRows().map(x => ({ id: x.id, size: x.size, color: x.color, qty: x.qty }));
  /* نفس الطلب = نفس الرقم السري، علشان لو النت قطع وبعته تاني مايتسجلش مرتين */
  const sig = JSON.stringify([items, c]);
  lastReq = lastReq || readStore(REQ_KEY, null);
  if (lastReq?.sig !== sig) lastReq = { sig, key: Date.now().toString(36) + Math.random().toString(36).slice(2, 10) };
  writeStore(REQ_KEY, lastReq);
  c.req = lastReq.key;
  let order;
  sending = true;
  $("#checkout").disabled = true;
  $("#checkout").textContent = "جاري إرسال الطلب...";
  try { order = await DB.createOrder(items, c); }
  catch (e) {
    toast(e.rejected ? e.message : "تعذر إرسال الطلب، اتأكد من النت ودوس تأكيد تاني (مش هيتسجل مرتين)");
    if (e.rejected) await reload();
    return;
  } finally { sending = false; $("#checkout").disabled = false; $("#checkout").textContent = "تأكيد الطلب"; }

  lastReq = null;
  writeStore(REQ_KEY, null);
  const s = data.settings, total = money(order.total);
  pixel("Purchase", "CompletePayment", order.total);
  const dep = c.payment === "deposit" ? order.deposit ?? depositAmount(s, order.total) : 0;
  const lines = order.items.map((x, i) => [`${i + 1}- ${x.name}`, x.size && `المقاس: ${x.size}`, x.color && `اللون: ${x.color}`, `الكمية: ${x.qty}`, `السعر: ${money(x.price * x.qty)}`].filter(Boolean).join("\n"));
  const url = waUrl(`السلام عليكم، أريد تأكيد الطلب التالي${order.no ? ` (رقم ${order.no})` : ""}:\n\n${lines.join("\n\n")}\n\nالمنتجات: ${money(order.sub)}\nالتوصيل: ${feeText(order.fee)}${order.discount ? `\nالخصم: ${money(order.discount)}` : ""}\nالإجمالي: ${total}\nالدفع: ${PAY[c.payment]}${dep ? `\nالعربون: ${money(dep)}\nالباقي عند الاستلام: ${money(order.total - dep)}` : ""}${c.payment === "vodafone" ? ` من رقم ${c.payFrom}` : ""}\n\nالاسم: ${c.name}\nالموبايل: ${c.mobile}\nالمحافظة: ${c.gov}\nالعنوان: ${c.address}${c.notes ? "\nملاحظات: " + c.notes : ""}`);
  const payBox = c.payment === "vodafone" ? `<p>حوّل <b>${total}</b> فودافون كاش على</p><p class="pay-number" dir="ltr">${esc(s.vodafoneCash)}</p>`
    : c.payment === "card" ? `<p>ادفع <b>${total}</b> بالفيزا واكتب رقم الطلب في الدفع</p><a class="button dark" href="${esc(s.cardLink)}" target="_blank" rel="noopener">ادفع بالفيزا</a>` : "";
  const needsProof = s.proof !== "off" && ["vodafone", "transfer", "deposit"].includes(c.payment);
  const depBox = dep ? `<p>ادفع العربون <b>${money(dep)}</b></p>${[["محفظة", s.depositWallet], ["إنستاباي", s.depositInsta]].filter(x => x[1]).map(([t, v]) => `<p>${t}</p><p class="pay-number" dir="auto">${esc(v)}</p>`).join("")}${/^https:\/\//i.test(s.depositLink) ? `<a class="button dark" href="${esc(s.depositLink)}" target="_blank" rel="noopener">ادفع العربون بالفيزا</a>` : ""}<p>والباقي <b>${money(order.total - dep)}</b> عند الاستلام</p>` : "";
  const transferBox = c.payment === "transfer" ? `<p>حوّل <b>${total}</b> على</p><p class="pay-number" dir="auto">${esc(s.transferInfo)}</p>` : "";
  if (!direct) cart = [];
  buyNow = null;
  coupon = null;
  form.elements.coupon.value = "";
  setStep("bag");
  renderCart();
  $("#detail").innerHTML = `<div class="done"><div class="tick">✓</div>
    <h2>تم تسجيل طلبك</h2>
    ${order.no ? `<p>رقم طلبك: <b>${order.no}</b></p>` : ""}
    <p>الإجمالي: <b>${total}</b>${order.fee === null ? " + التوصيل" : ""}</p>
    ${payBox}${transferBox}${depBox}
    ${needsProof ? `<p>${s.holdHours === "0" ? "حوّل وابعت الصورة علشان نأكد طلبك." : `المنتجات محجوزة ليك ${num(Number(s.holdHours))} ساعة، حوّل وابعت الصورة قبلها.`}</p>` : ""}
    ${url ? `<p>${needsProof ? "بعد التحويل خد <b>سكرين شوت</b> وابعتها على واتساب من الزرار اللي تحت." : "ابعت التفاصيل على واتساب علشان التأكيد يبقى أسرع."}</p><a class="button${needsProof ? " full" : ""}" href="${esc(url)}" target="_blank" rel="noopener">${needsProof ? "ابعت السكرين على واتساب" : "إرسال على واتساب"}</a>` : "<p>هنتواصل معاك لتأكيد الطلب.</p>"}</div>`;
  $("#detail").onclick = null;
  swapLayer("#modal");
  $("#modal").scrollTop = 0;
}

const clearError = () => { $$("#orderForm .bad").forEach(x => x.classList.remove("bad")); $$("#orderForm .field-error").forEach(x => x.remove()); };

/* ---------- النوافذ (زر الرجوع في الموبايل بيقفلها) ---------- */
const layerOpen = () => !!$("#drawer.open, #modal.show, #sideMenu.open");
const pageUrl = () => location.pathname + location.search;
let lastFocus = null, closing = false;

const behind = on => $$("body > main, body > header, body > footer, body > .tabbar").forEach(el => el.inert = on);
function showLayer(sel) {
  if (!layerOpen()) lastFocus = document.activeElement;
  $("#drawer").classList.toggle("open", sel === "#drawer");
  $("#modal").classList.toggle("show", sel === "#modal");
  $("#sideMenu").classList.toggle("open", sel === "#sideMenu");
  $("#menuBtn").setAttribute("aria-expanded", sel === "#sideMenu");
  behind(true);
  $("#overlay").classList.add("show");
  document.body.classList.add("locked");
}
/* يفتح نافذة ويسجلها في تاريخ المتصفح مرة واحدة */
function openLayer(sel) {
  if (!history.state?.layer) history.pushState({ layer: true }, "");
  showLayer(sel);
  $(sel).querySelector(".icon-btn:not(.hidden), .modal-close")?.focus({ preventScroll: true });
}
/* من نافذة لنافذة من غير ما نزود خطوة رجوع */
function swapLayer(sel) {
  history.replaceState({ layer: true }, "", pageUrl());
  showLayer(sel);
}
function goProduct(id) {
  const url = "#p=" + id;
  if (history.state?.layer) history.replaceState({ layer: true }, "", url);
  else history.pushState({ layer: true }, "", url);
  openProduct(id);
}
function hideLayers() {
  if (!layerOpen()) return;
  $("#drawer").classList.remove("open"); $("#modal").classList.remove("show"); $("#sideMenu").classList.remove("open");
  $("#menuBtn").setAttribute("aria-expanded", "false");
  behind(false);
  $("#overlay").classList.remove("show"); document.body.classList.remove("locked");
  if (buyNow && !sending) { buyNow = null; setStep("bag"); renderCart(); }
  lastFocus?.focus?.({ preventScroll: true });
}
function closeAll() {
  if (closing) return;
  const wasLayer = history.state?.layer;
  hideLayers();
  if (wasLayer) { closing = true; history.back(); setTimeout(() => closing = false, 400); }
  else if (location.hash.startsWith("#p=")) history.replaceState(null, "", pageUrl());
}
function fromUrl() {
  closing = false;
  if (location.hash.startsWith("#p=")) openProduct(location.hash.slice(3));
  else hideLayers();
  /* زر رجوع الموبايل يخرج من المفضلة */
  if (favOnly && !history.state?.fav && !history.state?.layer) setFavOnly(false);
}

/* يجيب آخر تعديلات صاحب المتجر */
let loadedAt = 0, loadError = "";
async function reload() {
  let next;
  try { next = await DB.load(false, true); } catch (e) { loadError = e.message; return false; }
  if (!loadedAt || JSON.stringify(next) !== JSON.stringify(data)) paint(next);
  loadedAt = Date.now();
  return true;
}
function paint(next) {
  data = next;
  const first = !loadedAt, before = cart.length;
  loadedAt = Date.now();
  applySettings();
  /* الاشتراك خلص: المتجر يقف برسالة واضحة */
  const off = data.status?.active === false;
  document.body.classList.toggle("failed", off);
  if (off) { data.products = []; hideLayers(); }
  renderRails();
  renderSeen();
  renderProducts(first);
  renderCart();
  paintFavs();
  if (off) {
    $("#gridTitle").textContent = "المتجر متوقف مؤقتًا";
    $("#emptyText").textContent = "هنرجع قريب، شكرًا لصبرك.";
    $("#resetFilters").classList.add("hidden");
    return true;
  }
  if (cart.length < before) toast("فيه منتجات في الحقيبة مبقتش متاحة واتشالت");
  return true;
}

function bind() {
  document.addEventListener("click", e => {
    const link = e.target.closest("a[href^='#'], [data-cat]");
    if (!link) return;
    const cat = link.dataset.cat, target = link.getAttribute("href");
    if (cat) setCategory(cat);
    /* تنقل داخل الصفحة من غير ما يملا تاريخ المتصفح */
    if (!target) return;
    e.preventDefault();
    if (target === "#home") {
      if (!layerOpen()) return goHome();
      closeAll(); return setTimeout(goHome, 80);
    }
    if (layerOpen()) { closeAll(); setTimeout(() => $(target)?.scrollIntoView(), 80); }
    else $(target)?.scrollIntoView();
  });
  $("#grid").onclick = $("#deals").onclick = $("#fresh").onclick = $("#seen").onclick = productClick;
  $$("[data-more]").forEach(b => b.onclick = () => {
    $("#sort").value = b.dataset.more;
    setCategory("الكل");
    $("#products").scrollIntoView();
  });
  let typing;
  $("#search").oninput = () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      refreshList(false);
      if ($("#search").value.trim()) $("#products").scrollIntoView({ behavior: "instant" });
    }, 180);
  };
  $("#search").onkeydown = e => { if (e.key === "Enter") e.target.blur(); };
  $("#sort").onchange = () => refreshList();
  $("#searchBtn").onclick = () => {
    const open = !$(".header-row").classList.contains("search-open");
    setSearchOpen(open);
    if (open) return $("#search").focus();
    if ($("#search").value) { $("#search").value = ""; refreshList(false); }
  };
  $("#resetFilters").onclick = () => setCategory("الكل");
  const loadMore = () => {
    if ($("#loadMore").classList.contains("hidden")) return;
    shown += PAGE;
    renderProducts();
  };
  $("#loadMore").onclick = loadMore;
  if ("IntersectionObserver" in window) new IntersectionObserver(x => { if (x[0].isIntersecting) loadMore(); }, { rootMargin: "400px" }).observe($("#loadMore"));

  const showFavs = () => {
    if (favOnly) return goHome();
    setSearchOpen(false);
    $("#search").value = "";
    category = "الكل";
    $$("#filters button, #mainNav a").forEach(b => b.classList.toggle("active", b.dataset.cat === category));
    if (!history.state?.fav) history.pushState({ fav: true }, "", pageUrl());
    setFavOnly(true);
    scrollTo({ top: 0, behavior: "instant" });
  };
  const openCart = () => { buyNow = null; setStep("bag"); renderCart(); openLayer("#drawer"); };
  $("#favFilter").onclick = showFavs;
  $("#menuBtn").onclick = () => openLayer("#sideMenu");
  $("#cartOpen").onclick = openCart;
  $(".tabbar").onclick = e => {
    const tab = e.target.closest("button")?.dataset.tab;
    if (tab === "menu") openLayer("#sideMenu");
    if (tab === "fav") showFavs();
    if (tab === "cart") openCart();
  };
  $("#cartClose").onclick = $("#modalClose").onclick = $("#menuClose").onclick = $("#overlay").onclick = closeAll;
  $("#stepBack").onclick = () => { setStep("bag"); renderCart(); };
  $("#cartItems").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.shop !== undefined) { closeAll(); return setTimeout(() => $("#products").scrollIntoView(), 80); }
    if (b.dataset.remove !== undefined) {
      if (buyNow) return closeAll();
      cart.splice(Number(b.dataset.remove), 1);
    } else {
      const x = bagRows()[b.dataset.i], next = x.qty + Number(b.dataset.d);
      if (Number(b.dataset.d) > 0 && !roomFor(findProduct(x.id), x.size, x.color, bagRows())) return toast("وصلت لأقصى كمية متاحة");
      x.qty = buyNow ? Math.max(1, next) : next;
    }
    renderCart();
  };
  const form = $("#orderForm");
  form.elements.gov.onchange = renderCart;
  form.oninput = () => { clearError(); const f = Object.fromEntries(new FormData(form)); writeStore(CUSTOMER_KEY, Object.fromEntries(SAVED_FIELDS.map(k => [k, f[k]]))); updatePay(); };
  form.onsubmit = e => { e.preventDefault(); checkout(); };
  form.onkeydown = e => { if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); if (e.target.name === "coupon") $("#applyCoupon").click(); else checkout(); } };
  $("#checkout").onclick = checkout;
  $("#applyCoupon").onclick = async () => {
    const code = latinDigits(form.elements.coupon.value).trim();
    coupon = null;
    const button = $("#applyCoupon");
    button.disabled = true;
    if (code) {
      try { const percent = await DB.checkCoupon(code); if (percent) coupon = { code, percent }; toast(percent ? `تم خصم ${num(percent)}٪` : "الكود غير صحيح"); }
      catch { toast("تعذر التأكد من الكود"); }
    }
    button.disabled = false;
    renderCart();
  };
  form.elements.coupon.oninput = () => { if (coupon) { coupon = null; renderCart(); } };
  $("#trackForm").onsubmit = async e => {
    e.preventDefault();
    const f = e.target.elements, out = $("#trackResult");
    const no = Number(latinDigits(f.no.value).replace(/\D/g, "")), mobile = localMobile(f.mobile.value);
    if (!no || !mobile) return toast("اكتب رقم الطلب ورقم الموبايل");
    const button = e.target.querySelector("button");
    if (button.disabled) return;
    button.disabled = true;
    out.textContent = "جاري البحث...";
    try {
      const o = await DB.trackOrder(no, mobile);
      const at = ["new", "confirmed", "shipped", "done"].indexOf(o?.status);
      out.textContent = o ? `طلب #${o.no}: ${TRACK[o.status] || o.status} · ${money(o.total)}` : "مفيش طلب بالبيانات دي";
      if (o && at >= 0) out.insertAdjacentHTML("beforeend", `<ol style="list-style:none;padding:0">${["استلمنا الطلب", "اتأكد", "اتشحن", "وصل"].map((t, i) => `<li style="opacity:${i <= at ? 1 : .35}">${i <= at ? "✅" : "⬜"} ${t}</li>`).join("")}</ol>`);
    } catch { out.textContent = "تعذر التتبع، جرّب تاني"; }
    finally { button.disabled = false; }
  };
  $("#contactBtn").onclick = () => {
    const url = waUrl("السلام عليكم، عندي استفسار عن المنتجات.");
    if (!url) return toast("التواصل عبر واتساب غير متاح حاليًا");
    window.open(url, "_blank", "noopener");
  };
  document.addEventListener("keydown", e => { if (e.key === "Escape" && layerOpen()) closeAll(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !sending && Date.now() - loadedAt > 180000) reload(); });
  addEventListener("popstate", fromUrl);
  /* شريط الأقسام بيلزق تحت الهيدر مهما كان ارتفاعه */
  const headerHeight = () => document.documentElement.style.setProperty("--header-h", $("#header").offsetHeight + "px");
  if ("ResizeObserver" in window) new ResizeObserver(headerHeight).observe($("#header")); else headerHeight();
  addEventListener("scroll", () => $("#header").classList.toggle("scrolled", scrollY > 8), { passive: true });
}

async function start() {
  $("#orderForm").elements.gov.append(...GOVS.map(g => new Option(g)));
  cart = readList(CART_KEY);
  paintTabs();
  favs = readList(FAV_KEY);
  Object.entries(readStore(CUSTOMER_KEY, {})).forEach(([k, v]) => { if (!SAVED_FIELDS.includes(k)) return; const el = $(`#orderForm [name="${k}"]`); if (el) el.value = v; });
  history.scrollRestoration = "manual";
  /* لو الزبون زار قبل كده: المتجر يظهر فورًا من النسخة المحفوظة، والتحديث في الخلفية */
  const saved = !location.hash && DB.cached?.(), ready = () => document.documentElement.classList.remove("loading");
  if (saved) { paint(saved); bind(); ready(); }
  const ok = await reload();
  ready();
  if (!ok && !saved) {
    document.body.classList.add("failed");
    $("#grid").innerHTML = "";
    $("#gridTitle").textContent = "المتجر مش متاح دلوقتي";
    $("#emptyText").textContent = loadError || "تعذر تحميل المنتجات.";
    $("#resetFilters").textContent = "حاول تاني";
    $("#resetFilters").classList.remove("hidden");
    $("#resetFilters").onclick = () => location.reload();
    $("#empty").classList.remove("hidden");
    return;
  }
  if (saved) return;
  bind();
  if (location.hash.startsWith("#p=")) {
    /* رابط منتج مباشر: زر الرجوع يقفل المنتج ويفضل في المتجر */
    const id = location.hash.slice(3);
    history.replaceState(null, "", pageUrl());
    goProduct(id);
  }
  else if (location.hash.length > 1) $(`[id="${CSS.escape(location.hash.slice(1))}"]`)?.scrollIntoView();
}
start();
