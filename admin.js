"use strict";
const pending = new Map(), removed = new Set();
const PRIVATE = ["notify_phone", "notify_key", "coupons"];
let settingsDirty = false, saving = false, secret = null, formDirty = false, busyImages = 0;
let orderFilter = "", ordersLoaded = false, wanted = [];
const SWATCHES = ["#8a5a3b","#141312","#b23a48","#e0576b","#d9480f","#e8890c","#b08900","#2f7d4f","#0f766e","#0e7490","#1d4ed8","#4338ca","#7c3aed","#a21caf","#be185d","#475569"];
let data, orders = [], images = [], editId = "", editBase = null, pictures = { logo: "", heroImage: "" };
const STATUS = { new: "جديد", confirmed: "تم التأكيد", shipped: "في الشحن", done: "تم التسليم", cancelled: "ملغي" };
const TEXT_FIELDS = ["name", "phone", "accent", "announcement", "heroTitle", "heroText", "delivery", "zones", "freeOver", "facebook", "instagram", "tiktok", "hours", "address", "policy", "vodafoneCash", "cardLink", "transferInfo", "cod", "deposit", "depositWallet", "depositInsta", "depositLink", "theme", "shape", "eyebrow", "helpTitle", "helpText", "benefit", "proof", "holdHours", "fbPixel", "ttPixel"];
const split = v => [...new Set(v.split(/[,،]/).map(x => x.trim()).filter(Boolean))];
const show = id => {
  ["auth", "welcome", "app"].forEach(x => $("#" + x).classList.toggle("hidden", x !== id));
  if (id !== "app") $("#savebar").classList.add("hidden");
};

const validPhone = v => /^[1-9]\d{10,14}$/.test(waNumber(v));

/* تصغير الصور حتى يظل الموقع سريعًا */
/* WebP أصغر من JPG بنفس الجودة تقريبًا، ولو المتصفح ما بيعرفش يعمله بنرجع لـ JPG */
function shrink(file, max, type = "image/webp") {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext("2d");
      if (type !== "image/png") { g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); }
      g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const out = c.toDataURL(type, 0.82);
      resolve(out.startsWith(`data:${type}`) ? out : c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("bad image")); };
    img.src = url;
  });
}
async function readImages(files, max, type) {
  const out = [];
  for (const f of files) {
    try { out.push(await shrink(f, max, type)); }
    catch { toast("تعذر قراءة الصورة، جرّب صورة JPG أو PNG"); }
  }
  return out;
}

/* ينفذ العملية مع تعطيل الزر وإظهار أي خطأ */
async function run(button, task) {
  if (button) button.disabled = true;
  try { await task(); return true; }
  catch (e) {
    toast(e.name === "QuotaExceededError" ? "مساحة المتصفح ممتلئة" : e.message || "حصل خطأ");
    /* الجلسة انتهت: ارجع للدخول، والتغييرات اللي متحفظتش تفضل زي ما هي */
    if (e.expired) show("auth");
    return false;
  }
  finally { if (button) button.disabled = false; }
}

/* المنتجات بعد التغييرات اللي لسه متحفظتش */
function current() {
  const ids = new Set(data.products.map(p => p.id));
  return [...[...pending.values()].filter(p => !ids.has(p.id)).reverse(), ...data.products.map(p => pending.get(p.id) || p)];
}
function updateBar() {
  const n = pending.size + removed.size + (settingsDirty ? 1 : 0);
  $("#savebar").classList.toggle("hidden", !n);
  $("#saveCount").textContent = `تغييرات لسه متحفظتش (${n})`;
}
function stage(p) {
  pending.set(p.id, p);
  render();
}

function render() {
  applyBrand(data.settings);
  if (settingsDirty) markSwatch();
  const fresh = orders.filter(o => o.status === "new").length, all = current();
  $("#stats").innerHTML = [["منتج", all.length], ["منتج خلص", all.filter(p => p.soldOut).length], ["طلب جديد", fresh]]
    .map(([t, n]) => `<div><b>${num(n)}</b><span>${t}</span></div>`).join("");
  const q = normalizeText($("#adminSearch").value);
  const items = all.filter(p => normalizeText(`${p.name} ${p.category}`).includes(q)).sort((a, b) => b.soldOut - a.soldOut);
  const waiting = id => orders.some(o => o.status === "new" && o.items.some(x => x.id === id));
  $("#list").innerHTML = items.map(p => {
    const gone = removed.has(p.id), changed = pending.has(p.id);
    const tags = [
      p.soldOut ? ["bad", waiting(p.id) ? "خلص، وفيه طلب لسه متأكدش" : "خلص (زوّد الكمية لما يتوفر)"] : p.stock !== "" ? [p.stock <= 3 ? "warn" : "", `متاح ${num(p.stock)}`] : null,
      p.hidden ? ["warn", "مخفي"] : null,
      data.settings.categories.includes(p.category) ? null : ["warn", "قسمه اتشال، عدّله"],
      gone ? ["bad", "هيتحذف بعد الحفظ"] : changed ? ["warn", "لسه متحفظش"] : null
    ].filter(Boolean);
    return `<div class="item${p.hidden || gone ? " off" : ""}${changed || gone ? " changed" : ""}" data-id="${p.id}">
    <span class="pic">${p.images[0] ? `<img src="${esc(thumbOf(p.images[0]))}" alt="" loading="lazy">` : art(p.category)}</span>
    <div><b>${esc(p.name)}</b><small>${esc(p.category)} · ${money(p.price)}</small><span class="tags">${tags.map(([c, t]) => `<i class="${c}">${t}</i>`).join("")}</span></div>
    <div class="btns">${gone ? '<button data-act="undo">تراجع</button>' : `<button data-act="edit">تعديل</button><button data-act="copy">نسخ</button><button data-act="delete">حذف</button>`}</div>
  </div>`; }).join("") || '<p class="empty">لا توجد منتجات. اضغط «منتج جديد».</p>';
  $("#newBadge").textContent = num(fresh);
  $("#newBadge").classList.toggle("hidden", !fresh);
  updateBar();
}

function readSettings() {
  const f = $("#settingsForm").elements, next = { ...data.settings, ...pictures };
  for (const k of TEXT_FIELDS) next[k] = f[k].value.trim();
  next.categories = split(f.categories.value).filter(c => c !== "الكل");
  const bad = next.zones.split("\n").map(l => l.trim()).filter(Boolean).find(l => { const [g, v] = l.split("=").map(x => x.trim()); return !GOVS.includes(g) || !/^\d+$/.test(latinDigits(v)); });
  if (bad) throw new Error(`راجع السطر: ${bad}`);
  next.zones = latinDigits(next.zones);
  next.vodafoneCash = latinDigits(next.vodafoneCash).replace(/[\s-]/g, "");
  next.deposit = latinDigits(next.deposit).replace(/\s/g, "").replace("٪", "%");
  if (next.deposit && !/^([1-9]\d?%|100%|[1-9]\d*)$/.test(next.deposit)) throw new Error("العربون: اكتب مبلغ زي 50 أو نسبة زي 20%");
  next.depositWallet = latinDigits(next.depositWallet).replace(/[\s-]/g, "");
  if (next.depositWallet && !/^01[0125]\d{8}$/.test(next.depositWallet)) throw new Error("رقم محفظة العربون لازم ١١ رقم");
  next.depositLink = next.depositLink.replace(/^https:/i, "https:");
  if (next.depositLink && !/^https:\/\/\S+$/.test(next.depositLink)) throw new Error("رابط فيزا العربون لازم يبدأ بـ https://");
  if (next.deposit && !next.depositWallet && !next.depositInsta && !next.depositLink) throw new Error("العربون محتاج محفظة أو إنستاباي أو رابط فيزا خاص بيه");
  if (!next.name) throw new Error("اكتب اسم المتجر");
  if (!validPhone(next.phone)) throw new Error("رقم الواتساب غير صحيح (١١ رقم)");
  if (next.vodafoneCash && !/^010\d{8}$/.test(next.vodafoneCash)) throw new Error("رقم فودافون كاش لازم ١١ رقم ويبدأ بـ 010");
  next.cardLink = next.cardLink.replace(/^https:/i, "https:");
  if (next.cardLink && !/^https:\/\/\S+$/.test(next.cardLink)) throw new Error("رابط الفيزا لازم يبدأ بـ https://");
  for (const k of ["delivery", "freeOver"]) {
    if (next[k] === "") continue;
    const n = toNumber(next[k]);
    if (Number.isNaN(n)) throw new Error("سعر التوصيل لازم يكون رقم صفر أو أكبر");
    next[k] = String(n);
  }
  if (next.fbPixel && !/^\d{5,20}$/.test(next.fbPixel)) throw new Error("رقم Facebook Pixel أرقام بس");
  if (next.ttPixel && !/^[A-Z0-9]{10,30}$/i.test(next.ttPixel)) throw new Error("كود TikTok Pixel غير صحيح");
  if (!next.categories.length) throw new Error("اكتب قسم واحد على الأقل");
  if (f.password.value && f.password.value.length < 8) throw new Error("كلمة السر ٨ حروف على الأقل");
  return next;
}

function readPrivate() {
  const f = $("#settingsForm").elements;
  const v = { notify_phone: latinDigits(f.notify_phone.value).replace(/[\s-]/g, "").replace(/^00/, "+"), notify_key: f.notify_key.value.trim(), coupons: latinDigits(f.coupons.value).trim().toUpperCase() };
  if (v.notify_phone && !validPhone(v.notify_phone)) throw new Error("رقم الإشعار غير صحيح");
  const bad = v.coupons.split("\n").map(l => l.trim()).filter(Boolean).find(l => !/^[^=\s]{2,20}\s*=\s*([1-9]|[1-8]\d|90)(\s*=\s*(\d{4}-\d{2}-\d{2})?(\s*=\s*\d{1,6})?)?$/.test(l));
  if (bad) throw new Error(`راجع كود الخصم: ${bad}`);
  return v;
}

async function loadReport() {
  await run(null, async () => {
    const r = await DB.report();
    $("#report").innerHTML = `<div class="stats report">${r.periods.map(p => `<div><b>${money(p.total)}</b><span>${p.name} · ${num(p.count)} طلب</span></div>`).join("")}</div>
      <p class="hint">المبيعات من غير مصاريف التوصيل.</p><div class="note"><h3>الأكتر مبيعًا</h3>${r.top.map(t => `<p>${esc(t.name)} × ${num(t.qty)}</p>`).join("") || "<p>لسه مفيش مبيعات مؤكدة.</p>"}</div>`;
  });
}

async function loadReviews() {
  await run(null, async () => {
    const list = await DB.listReviews();
    $("#reviewList").innerHTML = list.map(r => `<div class="order" data-id="${esc(r.id)}">
      <header><b>${esc(r.name)} · ${num(r.stars)} من ٥</b><span>${esc(data.products.find(p => p.id === r.product_id)?.name || "")}</span></header>
      <p>${esc(r.comment)}</p><button class="button">حذف</button></div>`).join("") || '<p class="empty">لسه مفيش تقييمات.</p>';
    wanted = await DB.listRequests();
    $("#reviewList").insertAdjacentHTML("beforeend", "<h3>مستنيين المنتج يتوفر</h3>" + (wanted.map((w, i) => `<p>${esc(data.products.find(p => p.id === w.product_id)?.name || "")} ${esc(w.want)} · <a href="https://wa.me/${waNumber(w.mobile)}" target="_blank" rel="noopener">${esc(w.mobile)}</a> <button type="button" class="button" data-w="${i}">تم، امسحه</button></p>`).join("") || "<p>مفيش طلبات.</p>"));
  });
}

/* يحفظ كل التغييرات مرة واحدة، واللي يفشل يفضل في القايمة */
async function saveAll() {
  if (formDirty) throw new Error("احفظ المنتج المفتوح الأول، أو دوس «إلغاء»");
  const next = settingsDirty ? readSettings() : null;
  const hidden = settingsDirty && secret ? readPrivate() : null;
  if (next) {
    if (hidden) { await DB.savePrivate(hidden); secret = hidden; }
    const password = $("#settingsForm").elements.password;
    await DB.saveSettings(next);
    if (password.value) { await DB.changePassword(password.value); password.value = ""; }
    settingsDirty = false;
  }
  for (const [id, p] of [...pending]) { await DB.saveProduct({ ...p }); pending.delete(id); }
  for (const id of [...removed]) {
    const p = data.products.find(x => x.id === id);
    if (p) await DB.deleteProduct(p);
    removed.delete(id);
  }
}

function statusMessage(o) {
  const text = { new: "استلمنا طلبك، تأكد معانا البيانات؟", confirmed: "طلبك اتأكد ✅", shipped: "طلبك اتشحن 🚚", done: "طلبك وصل، شكرًا ليك 🌟", cancelled: "طلبك اتلغى. لو محتاج حاجة ابعتلنا." }[o.status] || "";
  return `أهلًا ${o.customer.name}، معاك ${data.settings.name}.\nطلب رقم ${o.no}: ${text}\nالإجمالي: ${money(o.total)}${o.fee === null ? " + التوصيل" : ""}`;
}

function renderOrders() {
  const q = normalizeText($("#orderSearch").value);
  const visible = orders.filter(o => (!orderFilter || o.status === orderFilter) && (!q || normalizeText(`${o.no} ${o.customer.name} ${o.customer.mobile}`).includes(q)));
  $("#orderFilters").innerHTML = [["", "الكل"], ...Object.entries(STATUS)].map(([k, v]) =>
    `<button class="filter${k === orderFilter ? " active" : ""}" data-status="${k}">${v} (${num(k ? orders.filter(o => o.status === k).length : orders.length)})</button>`).join("");
  $("#orders").innerHTML = visible.map(o => `<div class="order" data-id="${esc(o.id)}" data-status="${esc(o.status)}">
    <header><b>#${esc(o.no || "")} ${esc(o.customer.name)} <em>${STATUS[o.status] || ""}</em></b><span>${new Date(o.createdAt).toLocaleString("ar-EG", { dateStyle: "medium", timeStyle: "short" })}</span></header>
    <p><a class="phone" dir="ltr" href="tel:${esc(o.customer.mobile)}">${esc(o.customer.mobile)}</a></p><p>${esc([o.customer.gov, o.customer.address].filter(Boolean).join(" - "))}</p>
    ${o.customer.notes ? `<p>ملاحظات: ${esc(o.customer.notes)}</p>` : ""}
    <ul>${o.items.map(x => `<li>${esc(x.name)} × ${num(x.qty)} ${[x.size, x.color].filter(Boolean).map(esc).join(" · ")}</li>`).join("")}</ul>
    ${o.discount ? `<p>خصم ${esc(o.coupon)}: ${money(o.discount)}</p>` : ""}
    <p class="total"><span>الإجمالي</span><span>${money(o.total)}${o.fee === null ? " + التوصيل" : ""}</span></p>
    ${o.status === "new" && o.stockHeld === false && ["vodafone", "transfer", "card", "deposit"].includes(o.customer.payment) ? `<p class="held">${o.customer.noHold ? "الكمية مش محجوزة وهتتخصم لما تأكد. راجع التحويل قبل التأكيد." : "⏰ مدة الحجز خلصت والكمية رجعت للمخزون. راجع التحويل قبل ما تأكد."}</p>` : ""}
    ${o.customer.payment === "cod" ? '<p class="paid">الدفع عند الاستلام</p>' : o.customer.payment === "deposit" ? `<p class="paid">عربون ${money(o.customer.deposit)} · الباقي ${money(o.total - o.customer.deposit)} · راجع صورة التحويل على واتساب</p>` : o.customer.payment === "vodafone" ? `<p class="paid">فودافون كاش من ${esc(o.customer.payFrom)} · راجع التحويل قبل التأكيد</p>` : o.customer.payment === "transfer" ? '<p class="paid">تحويل · راجع صورة التحويل على واتساب والفلوس قبل التأكيد</p>' : o.customer.payment === "card" ? '<p class="paid">فيزا · راجع الدفع في حساب شركة الدفع قبل التأكيد</p>' : ""}
    
    <div class="actions">
      <select aria-label="حالة الطلب">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}"${k === o.status ? " selected" : ""}>${v}</option>`).join("")}</select>
      <a class="button" href="https://wa.me/${waNumber(o.customer.mobile)}?text=${encodeURIComponent(statusMessage(o))}" target="_blank" rel="noopener">واتساب</a>
      <a class="button" href="tel:${esc(o.customer.mobile)}">اتصال</a>
      <button class="button" data-act="print">طباعة الفاتورة</button>
      <button class="button danger" data-act="delete">حذف</button>
    </div></div>`).join("") || `<p class="empty">${orders.length ? "مفيش طلبات مطابقة." : "لسه مفيش طلبات."}</p>`;
}

function printInvoice(o) {
  const s = data.settings, c = o.customer, deposit = Number(c.deposit) || 0;
  const pay = { cod: "الدفع عند الاستلام", deposit: "عربون والباقي عند الاستلام", vodafone: "فودافون كاش", transfer: "تحويل", card: "فيزا" }[c.payment] || "";
  const checked = !["new", "cancelled"].includes(o.status); // التحويل بيتراجع قبل تأكيد الطلب
  const due = c.payment === "cod" ? money(o.total) : c.payment === "deposit" ? money(o.total - deposit) : checked ? "مدفوع مقدمًا" : `${money(o.total)} (التحويل لسه ما اتأكدش)`;
  const sub = o.sub ?? o.items.reduce((a, x) => a + x.price * x.qty, 0);
  const row = (label, value) => `<p><span>${label}</span><b>${value}</b></p>`;
  $("#invoice").innerHTML = `<header><h1>${esc(s.name)}</h1><p dir="ltr">${esc(s.phone)}</p>${s.address ? `<p>${esc(s.address)}</p>` : ""}</header>
    <h2>فاتورة طلب رقم ${esc(o.no)}</h2><p>${new Date(o.createdAt).toLocaleDateString("ar-EG", { dateStyle: "long" })}</p>
    <div class="to"><b>${esc(c.name)}</b><p dir="ltr">${esc(c.mobile)}</p><p>${esc([c.gov, c.address].filter(Boolean).join(" - "))}</p>${c.notes ? `<p>ملاحظات: ${esc(c.notes)}</p>` : ""}</div>
    <table><thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead><tbody>
    ${o.items.map(x => `<tr><td>${esc(x.name)} <small>${[x.size, x.color].filter(Boolean).map(esc).join(" · ")}</small></td><td>${num(x.qty)}</td><td>${money(x.price)}</td><td>${money(x.price * x.qty)}</td></tr>`).join("")}</tbody></table>
    <div class="sum">${row("المنتجات", money(sub))}${o.discount ? row("الخصم", "- " + money(o.discount)) : ""}${row("التوصيل", o.fee === null ? "يتحدد" : money(o.fee))}${row("الإجمالي", money(o.total))}${row("طريقة الدفع", pay)}${deposit ? row(checked ? "العربون" : "العربون (لسه ما اتأكدش)", money(deposit)) : ""}${row("المطلوب تحصيله", due + (o.fee === null ? " + التوصيل" : ""))}</div>`;
  window.print();
}

async function loadOrders(button) {
  await run(button, async () => {
    orders = await DB.listOrders();
    ordersLoaded = true;
    renderOrders(); render();
  });
}

/* يشوف الطلبات الجديدة كل دقيقة من غير ما يزعج صاحب المتجر */
async function pollOrders() {
  if (!ordersLoaded || saving || document.hidden || $("#app").classList.contains("hidden") || document.activeElement?.closest("#orders")) return;
  try {
    if (DB.latestOrder) {
      const [last] = await DB.latestOrder();
      if (!last || orders.some(o => o.id === last.id)) return;
    }
    const known = new Set(orders.map(o => o.id)), next = await DB.listOrders();
    const added = next.filter(o => !known.has(o.id)).length;
    orders = next;
    renderOrders(); render();
    if (added) toast(`🔔 وصلك ${num(added)} طلب جديد`);
  } catch {}
}

function previewImages() {
  $("#preview").innerHTML = images.map((src, i) => `<figure><img src="${esc(src)}" alt="">
    <button type="button" data-i="${i}" data-act="remove" aria-label="حذف الصورة">×</button>
    <button type="button" class="star" data-i="${i}" data-act="main" aria-label="صورة رئيسية">★</button></figure>`).join("");
}
function previewPictures() {
  for (const k in pictures) $(`[data-preview="${k}"]`).innerHTML = pictures[k]
    ? `<figure><img src="${esc(pictures[k])}" alt=""><button type="button" aria-label="حذف الصورة">×</button></figure>` : "";
}

/* خانة كمية لكل تركيبة مقاس ولون */
let variantValues = {};
function renderVariants() {
  const f = $("#productForm").elements, on = f.perVariant.checked;
  const sizes = split(f.sizes.value), colors = split(f.colors.value);
  $("#stockField").classList.toggle("hidden", on);
  $("#variantGrid").classList.toggle("hidden", !on);
  if (!on) return;
  $("#variantGrid").innerHTML = sizes.length || colors.length ? variantKeys(sizes, colors).map(k =>
    `<label>${esc(k.split("|").filter(Boolean).join(" · "))}<input data-variant="${esc(k)}" inputmode="numeric" placeholder="0" value="${esc(variantValues[k] ?? "")}"></label>`).join("")
    : '<p class="hint">اكتب المقاسات أو الألوان الأول.</p>';
}

function openForm(p) {
  const f = $("#productForm");
  f.reset();
  editId = p?.id || "";
  editBase = p ? p.base || { stock: p.stock, soldOut: p.soldOut, variants: { ...p.variants } } : null;
  images = [...(p?.images || [])];
  formDirty = false;
  const cats = data.settings.categories.includes(p?.category) || !p?.category ? data.settings.categories : [p.category, ...data.settings.categories];
  f.elements.category.innerHTML = cats.map(c => `<option>${esc(c)}</option>`).join("");
  $("#formTitle").textContent = p ? "تعديل المنتج" : "منتج جديد";
  if (p) {
    for (const k of ["name", "category", "price", "description"]) f.elements[k].value = p[k];
    f.elements.oldPrice.value = p.oldPrice || "";
    f.elements.stock.value = p.stock;
    f.elements.sizes.value = p.sizes.join("، ");
    f.elements.colors.value = p.colors.join("، ");
    for (const k of ["isNew", "hidden"]) f.elements[k].checked = p[k];
  }
  f.elements.perVariant.checked = !!p && hasVariants(p);
  variantValues = { ...p?.variants };
  renderVariants();
  previewImages();
  f.classList.remove("hidden");
  f.scrollIntoView({ behavior: "smooth" });
}

function fillSettings() {
  const f = $("#settingsForm");
  for (const k of TEXT_FIELDS) f.elements[k].value = data.settings[k];
  f.elements.categories.value = data.settings.categories.join("، ");
  if (secret) for (const k of PRIVATE) f.elements[k].value = secret[k];
  pictures = { logo: data.settings.logo, heroImage: data.settings.heroImage };
  previewPictures();
  markSwatch();
}
function markSwatch() {
  const v = $("#settingsForm").elements.accent.value.toLowerCase();
  $$("#swatches button").forEach(b => b.classList.toggle("on", b.dataset.color === v));
  document.documentElement.style.setProperty("--accent", v);
}
function touchSettings() { settingsDirty = true; updateBar(); }

async function enter() {
  data = await DB.load(true);
  if (!data.settings.name) return show("welcome");
  show("app");
  const st = data.status || {}, left = st.daysLeft;
  const note = st.active === false ? "⛔ اشتراك المتجر انتهى: المتجر مقفول قدام الزبائن ومش هتقدر تعدل لحد ما تجدد."
    : typeof left === "number" && left <= 7 ? `⏳ الاشتراك هينتهي ${left === 0 ? "النهارده" : `بعد ${num(left)} يوم`}، جدد علشان المتجر ما يقفش.` : "";
  $("#subNotice").textContent = note;
  $("#subNotice").classList.toggle("hidden", !note);
  try { secret = await DB.getPrivate(); } catch (e) { secret = null; toast("تعذر تحميل أكواد الخصم والإشعارات: " + e.message); }
  $("#demo").classList.toggle("hidden", DB.mode !== "local");
  render();
  if (!settingsDirty) fillSettings();
  loadOrders();
}

async function start() {
  const shopSlug = new URLSearchParams(location.search).get("shop") || "";
  if ($("#openStore")) $("#openStore").href = "index.html?shop=" + encodeURIComponent(shopSlug);
  const isLocal = DB.mode === "local", registered = await DB.hasAccount();
  $("#email").classList.toggle("hidden", isLocal);
  if (!registered) {
    $("#authTitle").textContent = "إنشاء كلمة سر";
    $("#authHint").textContent = "اختار كلمة سر للوحة التحكم (٨ حروف على الأقل).";
    $("#authBtn").textContent = "إنشاء";
  }
  $("#auth").onsubmit = e => {
    e.preventDefault();
    run($("#authBtn"), async () => {
      const password = $("#password").value;
      if (await DB.hasAccount()) await DB.login($("#email").value.trim(), password);
      else {
        if (password.length < 8) throw new Error("كلمة السر ٨ حروف على الأقل");
        await DB.register(password);
      }
      $("#password").value = "";
      await enter();
    });
  };
  $("#forgot").onclick = e => {
    const email = $("#email").value.trim();
    if (!email) return toast("اكتب الإيميل الأول");
    run(e.target, async () => { await DB.recover(email); toast("لو الإيميل مسجل هيوصلك رابط"); });
  };
  const link = new URLSearchParams(location.hash.slice(1));
  if (link.get("error")) {
    history.replaceState(null, "", location.pathname + location.search);
    toast("الرابط انتهى أو اتستخدم قبل كده، اطلب رابط جديد");
  }
  if (link.get("type") === "recovery") {
    const password = prompt("اكتب كلمة السر الجديدة (٨ حروف على الأقل)");
    history.replaceState(null, "", location.pathname + location.search);
    if (password?.length >= 8) run(null, async () => { await DB.resetPassword(link.get("access_token"), password); toast("اتغيرت، سجّل الدخول"); });
    else if (password !== null) toast("كلمة السر قصيرة، اطلب رابط جديد");
  }
  $("#welcome").onsubmit = e => {
    e.preventDefault();
    const f = e.target.elements;
    if (!validPhone(f.phone.value)) return toast("رقم الواتساب غير صحيح (١١ رقم)");
    if (!f.name.value.trim()) return toast("اكتب اسم المتجر");
    run(e.submitter, async () => {
      await DB.saveSettings({ ...data.settings, name: f.name.value.trim(), phone: f.phone.value.trim() });
      await enter();
    });
  };
  const logout = async () => {
    if (!$("#savebar").classList.contains("hidden") && !confirm("فيه تغييرات متحفظتش، تخرج؟")) return;
    pending.clear(); removed.clear(); settingsDirty = false; formDirty = false;
    await DB.logout(); location.reload();
  };
  $("#logout").onclick = $("#welcomeLogout").onclick = logout;
  addEventListener("beforeunload", e => { if (pending.size || removed.size || settingsDirty || formDirty) e.preventDefault(); });
  $("#saveAll").onclick = async e => {
    if (saving) return;
    saving = true;
    $("#app").inert = true;
    $("#discard").disabled = true;
    const ok = await run(e.target, saveAll);
    try {
      data = await DB.load(true);
      if (ok) { fillSettings(); $("#productForm").classList.add("hidden"); }
      render();
      if (ok) toast("تم الحفظ");
    } catch { toast("حدّث الصفحة علشان تشوف آخر البيانات"); }
    saving = false;
    $("#app").inert = false;
    $("#discard").disabled = false;
  };
  $("#discard").onclick = () => {
    if (!confirm("تلغي كل التغييرات اللي متحفظتش؟")) return;
    pending.clear(); removed.clear(); settingsDirty = false; formDirty = false;
    $("#productForm").classList.add("hidden");
    fillSettings(); render();
  };
  $("#testNotify").onclick = e => {
    if (settingsDirty) return toast("دوس «حفظ التغييرات» الأول");
    run(e.target, async () => toast(await DB.testNotify() ? "اتبعتت، استنى دقيقة على واتساب" : "اكتب الرقم والمفتاح واحفظ الأول"));
  };
  $("#reviewList").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.w !== undefined) {
      if (!confirm("تمسح الطلب ده من قايمة الانتظار؟")) return;
      return run(b, async () => { await DB.deleteRequest(wanted[b.dataset.w]); await loadReviews(); });
    }
    if (!confirm("حذف التقييم؟")) return;
    run(b, async () => { await DB.deleteReview(b.closest(".order").dataset.id); await loadReviews(); });
  };
  $("#backup").onclick = e => run(e.target, async () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(await DB.backup(), null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = `backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $("#swatches").innerHTML = SWATCHES.map(c => `<button type="button" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join("");
  $("#swatches").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    $("#settingsForm").elements.accent.value = b.dataset.color;
    markSwatch(); touchSettings();
  };
  $("#settingsForm").oninput = e => {
    if (e.target.type === "file") return;
    if (e.target.name === "accent") markSwatch();
    touchSettings();
  };
  $("#settingsForm").onsubmit = e => e.preventDefault();
  $$("[data-jump]").forEach(b => b.onclick = () => $("#" + b.dataset.jump).scrollIntoView({ behavior: "smooth" }));
  $("#copyLink").onclick = async () => {
    const url = new URL("index.html?shop=" + encodeURIComponent(new URLSearchParams(location.search).get("shop") || ""), location.href).href;
    try { await navigator.clipboard.writeText(url); toast("تم نسخ الرابط"); } catch { prompt("رابط الزبائن:", url); }
  };
  $$(".tabs button").forEach(b => b.onclick = () => {
    $$(".tabs button").forEach(x => x.classList.toggle("active", x === b));
    $$("[data-section]").forEach(s => s.classList.toggle("hidden", s.dataset.section !== b.dataset.tab));
    if (b.dataset.tab === "orders") loadOrders();
    if (b.dataset.tab === "report") loadReport();
    if (b.dataset.tab === "reviews") loadReviews();
  });

  const discardForm = () => !formDirty || confirm("المنتج المفتوح فيه تعديلات، تسيبها؟");
  $("#newProduct").onclick = () => { if (discardForm()) openForm(); };
  $("#cancel").onclick = () => { formDirty = false; $("#productForm").classList.add("hidden"); };
  $("#productForm").oninput = e => {
    formDirty = true;
    const t = e.target;
    if (t.dataset.variant !== undefined) variantValues[t.dataset.variant] = t.value;
    else if (["sizes", "colors", "perVariant"].includes(t.name)) renderVariants();
  };
  $("#adminSearch").oninput = render;
  $("#images").onchange = async e => {
    const input = e.target, target = images;
    formDirty = true;
    busyImages++;
    const added = await readImages(input.files, 1100);
    busyImages--;
    input.value = "";
    if (images !== target) return; // اتفتح منتج تاني وقت التحميل
    images.push(...added);
    previewImages();
  };
  $("#preview").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    const [src] = images.splice(Number(b.dataset.i), 1);
    if (b.dataset.act === "main") images.unshift(src);
    formDirty = true;
    previewImages();
  };
  $("#productForm").onsubmit = e => {
    e.preventDefault();
    const f = e.target.elements;
    if (busyImages) return toast("استنى ثانية، الصور لسه بتتحمل");
    const price = toNumber(f.price.value), oldPrice = f.oldPrice.value.trim() ? toNumber(f.oldPrice.value) : 0;
    let stock = f.stock.value.trim() ? toNumber(f.stock.value) : "";
    const variants = {};
    if (f.perVariant.checked) {
      const sizes = split(f.sizes.value), colors = split(f.colors.value);
      if (!sizes.length && !colors.length) return toast("اكتب المقاسات أو الألوان الأول");
      for (const k of variantKeys(sizes, colors)) {
        const raw = String(variantValues[k] ?? "").trim(), n = raw ? toNumber(raw) : 0;
        if (!Number.isInteger(n)) return toast("كل الكميات لازم تكون أرقام صحيحة");
        variants[k] = n;
      }
      stock = Object.values(variants).reduce((a, n) => a + n, 0);
    }
    if (!(price > 0)) return toast("اكتب سعر صحيح أكبر من صفر");
    if (Number.isNaN(oldPrice)) return toast("السعر قبل الخصم لازم يكون رقم");
    if (stock !== "" && !Number.isInteger(stock)) return toast("الكمية لازم تكون رقم صحيح");
    const p = {
      id: editId || "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), name: f.name.value.trim(), category: f.category.value,
      price, oldPrice, stock,
      sizes: split(f.sizes.value), colors: split(f.colors.value), variants, description: f.description.value.trim(),
      base: editBase, images: [...images], isNew: f.isNew.checked, soldOut: stock !== "" && stock <= 0, hidden: f.hidden.checked
    };
    if (!p.name) return toast("اكتب اسم المنتج");
    if (p.oldPrice && p.oldPrice <= p.price) return toast("السعر قبل الخصم لازم يكون أكبر من السعر");
    removed.delete(p.id);
    formDirty = false;
    stage(p);
    $("#productForm").classList.add("hidden");
    $("#saveAll").click();
  };
  $("#list").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    const id = b.closest(".item").dataset.id, p = current().find(x => x.id === id);
    if (b.dataset.act === "edit") return discardForm() && openForm(p);
    if (b.dataset.act === "copy") {
      if (!discardForm()) return;
      openForm({ ...p, name: `${p.name} (نسخة)`.slice(0, 120) });
      /* منتج جديد: من غير الصور، علشان حذف واحد ما يمسحش صور التاني */
      editId = ""; editBase = null; images = []; previewImages();
      formDirty = true;
      $("#formTitle").textContent = "نسخة من منتج";
      return;
    }
    if (b.dataset.act === "undo") removed.delete(id);
    else {
      if (!confirm(`حذف «${p.name}» نهائيًا؟`)) return;
      if (data.products.some(x => x.id === id)) { removed.add(id); pending.delete(id); }
      else pending.delete(id);
      if (editId === id) { formDirty = false; $("#productForm").classList.add("hidden"); }
    }
    render();
    if (b.dataset.act === "delete" && removed.has(id)) $("#saveAll").click();
  };

  $("#refreshOrders").onclick = e => loadOrders(e.target);
  $("#orderSearch").oninput = renderOrders;
  $("#orderFilters").onclick = e => {
    const b = e.target.closest("button");
    if (b) { orderFilter = b.dataset.status; renderOrders(); }
  };
  setInterval(pollOrders, 60000);
  $("#orders").onchange = e => {
    const id = e.target.closest(".order").dataset.id;
    const select = e.target;
    run(select, async () => { await DB.setOrderStatus(id, select.value); data = await DB.load(true); await loadOrders(); toast("تم تحديث الحالة");
    })
      .then(ok => { if (!ok) renderOrders(); });
  };
  $("#orders").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.act === "print") return printInvoice(orders.find(o => o.id === b.closest(".order").dataset.id));
    const id = b.closest(".order").dataset.id;
    const counted = ["confirmed", "shipped", "done"].includes(orders.find(o => o.id === id)?.status);
    if (!confirm(counted ? "الطلب ده محسوب في المبيعات. لو مسحته هيختفي من التقارير والزبون مش هيقدر يتتبعه أو يقيّمه. تمسحه؟" : "تأكيد حذف الطلب")) return;
    run(b, async () => { await DB.deleteOrder(id); await loadOrders(); });
  };

  $$("[data-image]").forEach(input => input.onchange = async () => {
    const key = input.dataset.image;
    const [src] = await readImages(input.files, key === "logo" ? 300 : 1600, key === "logo" ? "image/png" : "image/webp");
    input.value = "";
    if (src) { pictures[key] = src; previewPictures(); touchSettings(); }
  });
  $$("[data-preview]").forEach(box => box.onclick = e => { if (e.target.closest("button")) { pictures[box.dataset.preview] = ""; previewPictures(); touchSettings(); } });
  if (await DB.isLoggedIn()) await enter();
  else show("auth");
}
start().catch(e => { show("auth"); toast("تعذر الاتصال بقاعدة البيانات: " + e.message); });
