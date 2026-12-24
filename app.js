"use strict";
const CART_KEY = "shop_cart", CUSTOMER_KEY = "shop_customer", FAV_KEY = "shop_favs";
let data, cart = [], favs = [], category = "الكل", favOnly = false, sending = false;

const readStore = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
const writeStore = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const findProduct = id => data.products.find(p => p.id === id);
const picture = p => p.images[0] ? `<img src="${esc(p.images[0])}" alt="${esc(p.name)}" loading="lazy">` : art(p.category);
const onSale = p => p.oldPrice > p.price;
const priceHtml = p => `<b>${money(p.price)}</b>${onSale(p) ? ` <s>${money(p.oldPrice)}</s>` : ""}`;

function applySettings() {
  const s = data.settings;
  applyBrand(s);
  document.title = s.name || DEFAULT_NAME;
  $("#announcement").textContent = s.announcement;
  $("#announcement").classList.toggle("hidden", !s.announcement);
  $("#heroTitle").textContent = s.heroTitle;
  $("#heroText").textContent = s.heroText;
  $("#heroArt").innerHTML = s.heroImage
    ? `<img src="${esc(s.heroImage)}" alt="">`
    : s.categories.slice(0, 3).map(c => `<a class="arch" href="#products" data-cat="${esc(c)}">${art(c)}<span>${esc(c)}</span></a>`).join("");
  $("#mainNav").innerHTML = `<a href="#home">الرئيسية</a><a href="#products" data-cat="الكل">كل المنتجات</a>` +
    s.categories.slice(0, 4).map(c => `<a href="#products" data-cat="${esc(c)}">${esc(c)}</a>`).join("") + `<a href="#contact">تواصل معنا</a>`;
  $("#filters").innerHTML = ["الكل", ...s.categories].map(c => `<button class="filter${c === category ? " active" : ""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("");
  if (s.freeOver !== "") $("#deliveryNote").textContent = `مجاني للطلبات من ${money(s.freeOver)}`;

  const info = [["📍 العنوان", s.address], ["🕒 مواعيد العمل", s.hours], ["🔁 الاستبدال والاسترجاع", s.policy]].filter(x => x[1]);
  $("#info").innerHTML = info.map(([t, v]) => `<div><h3>${t}</h3><p>${esc(v)}</p></div>`).join("");
  $("#info").classList.toggle("hidden", !info.length);
  $("#social").innerHTML = [["فيسبوك", s.facebook], ["إنستجرام", s.instagram], ["تيك توك", s.tiktok]]
    .filter(x => safeLink(x[1])).map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${t}</a>`).join("");
}

function setCategory(cat) {
  category = cat;
  $$("#filters button").forEach(b => b.classList.toggle("active", b.dataset.cat === cat));
  renderProducts();
}

const card = p => {
  const tag = p.soldOut ? "نفدت الكمية" : onSale(p) ? `خصم ${num(Math.round((1 - p.price / p.oldPrice) * 100))}٪` : p.isNew ? "جديد" : "";
  return `<div class="card-wrap">
    <button class="card${p.soldOut ? " sold" : ""}" data-id="${p.id}">
      <span class="thumb">${picture(p)}${tag ? `<em>${tag}</em>` : ""}</span>
      <span class="name">${esc(p.name)}</span><span class="price">${priceHtml(p)}</span></button>
    <button class="heart${favs.includes(p.id) ? " on" : ""}" data-fav="${p.id}" aria-label="المفضلة">${favs.includes(p.id) ? "♥" : "♡"}</button>
  </div>`;
};

function renderProducts() {
  const q = normalizeText($("#search").value), sort = $("#sort").value;
  const items = data.products.filter(p => (category === "الكل" || p.category === category) && (!favOnly || favs.includes(p.id)) &&
    (!q || normalizeText(`${p.name} ${p.category} ${p.description}`).includes(q)));
  if (sort === "low") items.sort((a, b) => a.price - b.price);
  else if (sort === "high") items.sort((a, b) => b.price - a.price);
  else if (sort === "sale") items.sort((a, b) => onSale(b) - onSale(a));
  $("#grid").innerHTML = items.map(card).join("");
  $("#empty").textContent = favOnly && !favs.length ? "لسه مضفتش حاجة للمفضلة." : "لا توجد منتجات مطابقة حاليًا.";
  $("#empty").classList.toggle("hidden", items.length > 0);
}

function toggleFav(id) {
  favs = favs.includes(id) ? favs.filter(x => x !== id) : [...favs, id];
  writeStore(FAV_KEY, favs);
  renderProducts();
}

/* ---------- تفاصيل المنتج (لكل منتج رابط خاص #p=...) ---------- */
function openProduct(id) {
  const p = findProduct(id);
  if (!p) return;
  const chosen = { size: p.sizes.length === 1 ? p.sizes[0] : "", color: p.colors.length === 1 ? p.colors[0] : "", qty: 1 };
  const choices = (key, label, values) => values.length ? `<div class="label">${label}</div><div class="choices" data-key="${key}">
    ${values.map(v => `<button class="choice${chosen[key] === v ? " selected" : ""}" data-value="${esc(v)}">${esc(v)}</button>`).join("")}</div>` : "";
  const related = data.products.filter(x => x.category === p.category && x.id !== p.id && !x.soldOut).slice(0, 4);
  $("#detail").innerHTML = `<div class="detail">
    <div><div class="detail-image" id="mainImage">${picture(p)}</div>
      ${p.images.length > 1 ? `<div class="thumbs">${p.images.map(src => `<button><img src="${esc(src)}" alt=""></button>`).join("")}</div>` : ""}</div>
    <div class="detail-copy">
      <p class="eyebrow">${esc(p.category)}</p><h2>${esc(p.name)}</h2>
      <div class="detail-price">${priceHtml(p)}</div>
      <p class="desc">${esc(p.description)}</p>
      ${choices("size", "المقاس", p.sizes)}${choices("color", "اللون", p.colors)}
      <div class="label">الكمية</div>
      <div class="stepper"><button data-step="-1">−</button><strong id="qty">١</strong><button data-step="1">＋</button></div>
      <button class="button dark full" id="add" ${p.soldOut ? "disabled" : ""}>${p.soldOut ? "نفدت الكمية" : "أضف إلى الحقيبة"}</button>
      <button class="button full share" id="share">مشاركة المنتج</button>
    </div></div>
    ${related.length ? `<div class="related"><h3>ممكن يعجبك كمان</h3><div class="product-grid">${related.map(card).join("")}</div></div>` : ""}`;
  $("#detail").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.fav) { toggleFav(b.dataset.fav); openProduct(p.id); }
    else if (b.dataset.id) { history.replaceState(null, "", "#p=" + b.dataset.id); openProduct(b.dataset.id); $("#modal").scrollTop = 0; }
    else if (b.classList.contains("choice")) {
      chosen[b.parentElement.dataset.key] = b.dataset.value;
      $$(".choice", b.parentElement).forEach(x => x.classList.toggle("selected", x === b));
    } else if (b.dataset.step) {
      chosen.qty = Math.min(20, Math.max(1, chosen.qty + Number(b.dataset.step)));
      $("#qty").textContent = num(chosen.qty);
    } else if (b.parentElement.classList.contains("thumbs")) {
      $("#mainImage").innerHTML = b.innerHTML;
    } else if (b.id === "share") share(p);
    else if (b.id === "add") {
      if (p.sizes.length && !chosen.size) return toast("اختر المقاس أولًا");
      if (p.colors.length && !chosen.color) return toast("اختر اللون أولًا");
      const same = cart.find(x => x.id === p.id && x.size === chosen.size && x.color === chosen.color);
      if (same) same.qty = Math.min(20, same.qty + chosen.qty); else cart.push({ id: p.id, ...chosen });
      renderCart();
      closeAll();
      openLayer("#drawer");
    }
  };
  openLayer("#modal");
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
const totals = () => orderTotals(cart.map(x => ({ price: findProduct(x.id).price, qty: x.qty })), data.settings, $("#orderForm").elements.gov.value);

function renderCart() {
  cart = cart.filter(x => { const p = findProduct(x.id); return p && !p.soldOut && x.qty > 0; });
  writeStore(CART_KEY, cart);
  $("#cartCount").textContent = num(cart.reduce((a, x) => a + x.qty, 0));
  $("#cartItems").innerHTML = cart.length ? cart.map((x, i) => {
    const p = findProduct(x.id);
    return `<div class="row"><span class="row-img">${picture(p)}</span>
      <div><h4>${esc(p.name)}</h4><p>${[x.size, x.color].filter(Boolean).map(esc).join(" · ")}</p><p>${money(p.price * x.qty)}</p>
      <div class="stepper small"><button data-i="${i}" data-d="-1">−</button><strong>${num(x.qty)}</strong><button data-i="${i}" data-d="1">＋</button></div></div>
      <button class="remove" data-remove="${i}" aria-label="حذف">×</button></div>`;
  }).join("") : '<p class="empty">الحقيبة فارغة.</p>';
  $("#orderForm").classList.toggle("hidden", !cart.length);
  const t = totals();
  $("#subTotal").textContent = money(t.sub);
  $("#delivery").textContent = cart.length ? feeText(t.fee) : "—";
  $("#total").textContent = money(cart.length ? t.total : 0);
}

const waUrl = message => {
  const phone = waNumber(data.settings.phone);
  return phone ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : "";
};

async function checkout() {
  if (sending) return;
  if (!cart.length) return toast("الحقيبة فارغة");
  const form = $("#orderForm");
  const c = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v.trim()]));
  c.mobile = latinDigits(c.mobile).replace(/[\s-]/g, "").replace(/^\+?2(?=01)/, "");
  const fail = (field, msg) => { form.elements[field].focus(); form.elements[field].scrollIntoView({ block: "center" }); toast(msg); };
  if (c.name.length < 2) return fail("name", "اكتب الاسم");
  if (!/^01\d{9}$/.test(c.mobile)) return fail("mobile", "اكتب رقم موبايل صحيح (١١ رقم)");
  if (!c.gov) return fail("gov", "اختار المحافظة");
  if (c.address.length < 5) return fail("address", "اكتب العنوان بالتفصيل");

  const items = cart.map(x => ({ id: x.id, size: x.size, color: x.color, qty: x.qty }));
  const rows = cart.map(x => ({ ...x, name: findProduct(x.id).name, price: findProduct(x.id).price }));
  let order, saved = true;
  sending = true;
  $("#checkout").disabled = true;
  try { order = await DB.createOrder(items, c); }
  catch (e) {
    if (e.rejected) { toast(e.message); await reload(); return; }
    saved = false;
    order = { items: rows, ...totals() };
  } finally { sending = false; $("#checkout").disabled = false; }

  const lines = order.items.map((x, i) => [`${i + 1}- ${x.name}`, x.size && `المقاس: ${x.size}`, x.color && `اللون: ${x.color}`, `الكمية: ${x.qty}`, `السعر: ${money(x.price * x.qty)}`].filter(Boolean).join("\n"));
  const url = waUrl(`السلام عليكم، أريد تأكيد الطلب التالي${order.no ? ` (رقم ${order.no})` : ""}:\n\n${lines.join("\n\n")}\n\nالمنتجات: ${money(order.sub)}\nالتوصيل: ${feeText(order.fee)}\nالإجمالي: ${money(order.total)}\n\nالاسم: ${c.name}\nالموبايل: ${c.mobile}\nالمحافظة: ${c.gov}\nالعنوان: ${c.address}${c.notes ? "\nملاحظات: " + c.notes : ""}`);
  if (!saved && !url) return toast("تعذر إرسال الطلب، جرّب مرة تانية");
  cart = saved ? [] : cart;
  if (saved) await reload(); else renderCart();
  closeAll();
  $("#detail").innerHTML = `<div class="done"><div class="tick">✓</div>
    <h2>${saved ? "تم تسجيل طلبك" : "خطوة أخيرة"}</h2>
    ${order.no ? `<p>رقم طلبك: <b>${order.no}</b></p>` : ""}
    <p>الإجمالي: <b>${money(order.total)}</b></p>
    ${url ? `<p>${saved ? "ابعت التفاصيل على واتساب علشان التأكيد يبقى أسرع." : "ابعت الطلب على واتساب علشان يوصلنا."}</p>
    <a class="button dark" href="${esc(url)}" target="_blank" rel="noopener">إرسال على واتساب</a>` : "<p>هنتواصل معاك لتأكيد الطلب.</p>"}</div>`;
  $("#detail").onclick = null;
  openLayer("#modal");
}

/* ---------- النوافذ ---------- */
function openLayer(sel) { $(sel).classList.add(sel === "#drawer" ? "open" : "show"); $("#overlay").classList.add("show"); document.body.classList.add("locked"); }
function closeAll() {
  $("#drawer").classList.remove("open"); $("#modal").classList.remove("show"); $("#overlay").classList.remove("show"); document.body.classList.remove("locked");
  if (location.hash.startsWith("#p=")) history.replaceState(null, "", location.pathname + location.search);
}
function fromHash() {
  if (location.hash.startsWith("#p=")) openProduct(location.hash.slice(3));
  else if ($("#modal").classList.contains("show")) closeAll();
}

/* يجيب آخر تعديلات صاحب المتجر */
async function reload() {
  try { data = await DB.load(false); } catch { return false; }
  applySettings();
  renderProducts();
  renderCart();
  return true;
}

async function start() {
  $("#orderForm").elements.gov.append(...GOVS.map(g => new Option(g)));
  cart = readStore(CART_KEY, []);
  favs = readStore(FAV_KEY, []);
  Object.entries(readStore(CUSTOMER_KEY, {})).forEach(([k, v]) => { const el = $(`#orderForm [name="${k}"]`); if (el) el.value = v; });
  if (!await reload()) {
    $("#grid").innerHTML = "";
    $("#empty").textContent = "تعذر تحميل المنتجات، حدّث الصفحة.";
    $("#empty").classList.remove("hidden");
    return;
  }

  document.addEventListener("click", e => {
    const cat = e.target.closest("[data-cat]");
    if (cat) setCategory(cat.dataset.cat);
    if (e.target.closest("#mainNav a")) $("#mainNav").classList.remove("open");
  });
  $("#grid").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.fav) toggleFav(b.dataset.fav);
    else location.hash = "p=" + b.dataset.id;
  };
  $("#search").oninput = renderProducts;
  $("#sort").onchange = renderProducts;
  $("#favFilter").onclick = () => {
    favOnly = !favOnly;
    $("#favFilter").classList.toggle("on", favOnly);
    $("#favFilter").textContent = favOnly ? "♥" : "♡";
    renderProducts();
    $("#products").scrollIntoView();
  };
  $("#menuBtn").onclick = () => $("#mainNav").classList.toggle("open");
  $("#cartOpen").onclick = () => openLayer("#drawer");
  $("#cartClose").onclick = $("#modalClose").onclick = $("#overlay").onclick = closeAll;
  $("#cartItems").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.remove !== undefined) cart.splice(Number(b.dataset.remove), 1);
    else cart[b.dataset.i].qty = Math.min(20, cart[b.dataset.i].qty + Number(b.dataset.d));
    renderCart();
  };
  $("#orderForm").elements.gov.onchange = renderCart;
  $("#orderForm").oninput = () => { const { notes, ...rest } = Object.fromEntries(new FormData($("#orderForm"))); writeStore(CUSTOMER_KEY, rest); };
  $("#orderForm").onsubmit = e => { e.preventDefault(); checkout(); };
  $("#checkout").onclick = checkout;
  $("#contactBtn").onclick = () => {
    const url = waUrl("السلام عليكم، عندي استفسار عن المنتجات.");
    if (!url) return toast("التواصل عبر واتساب غير متاح حاليًا");
    window.open(url, "_blank", "noopener");
  };
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeAll(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) reload(); });
  addEventListener("hashchange", fromHash);
  fromHash();
}
start();
