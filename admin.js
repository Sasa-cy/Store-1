"use strict";
let data, orders = [], images = [], editId = "", pictures = { logo: "", heroImage: "" };
const STATUS = { new: "جديد", confirmed: "تم التأكيد", shipped: "في الشحن", done: "تم التسليم", cancelled: "ملغي" };
const TEXT_FIELDS = ["name", "phone", "accent", "announcement", "heroTitle", "heroText", "delivery", "zones", "freeOver", "facebook", "instagram", "tiktok", "hours", "address", "policy"];
const split = v => [...new Set(v.split(/[,،]/).map(x => x.trim()).filter(Boolean))];
const show = id => ["auth", "welcome", "app"].forEach(x => $("#" + x).classList.toggle("hidden", x !== id));

/* تصغير الصور حتى يظل الموقع سريعًا */
function shrink(file, max, type = "image/jpeg") {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext("2d");
      if (type === "image/jpeg") { g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); }
      g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL(type, 0.82));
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
  catch (e) { toast(e.name === "QuotaExceededError" ? "مساحة المتصفح ممتلئة" : e.message || "حصل خطأ"); return false; }
  finally { if (button) button.disabled = false; }
}

function render() {
  applyBrand(data.settings);
  const fresh = orders.filter(o => o.status === "new").length;
  $("#stats").innerHTML = [["منتج", data.products.length], ["نفدت كميته", data.products.filter(p => p.soldOut).length], ["طلب جديد", fresh]]
    .map(([t, n]) => `<div><b>${num(n)}</b><span>${t}</span></div>`).join("");
  const q = normalizeText($("#adminSearch").value);
  const items = data.products.filter(p => normalizeText(`${p.name} ${p.category}`).includes(q));
  $("#list").innerHTML = items.map(p => `<div class="item${p.hidden ? " off" : ""}" data-id="${p.id}">
    <span class="pic">${p.images[0] ? `<img src="${esc(p.images[0])}" alt="">` : art(p.category)}</span>
    <div><b>${esc(p.name)}</b><small>${esc(p.category)} · ${money(p.price)}${p.stock !== "" ? ` · متاح ${num(p.stock)}` : ""}${p.soldOut ? " · نفدت" : ""}${p.hidden ? " · مخفي" : ""}</small></div>
    <div class="btns"><button data-act="edit">تعديل</button><button data-act="sold">${p.soldOut ? "متوفر" : "نفدت"}</button><button data-act="delete">حذف</button></div>
  </div>`).join("") || '<p class="empty">لا توجد منتجات. اضغط «منتج جديد».</p>';
}

function renderOrders() {
  $("#orders").innerHTML = orders.map(o => `<div class="order" data-id="${esc(o.id)}" data-status="${esc(o.status)}">
    <header><b>#${esc(o.no || "")} ${esc(o.customer.name)}</b><span>${new Date(o.createdAt).toLocaleString("ar-EG", { dateStyle: "medium", timeStyle: "short" })}</span></header>
    <p dir="ltr" style="text-align:right">${esc(o.customer.mobile)}</p><p>${esc([o.customer.gov, o.customer.address].filter(Boolean).join(" - "))}</p>
    ${o.customer.notes ? `<p>ملاحظات: ${esc(o.customer.notes)}</p>` : ""}
    <ul>${o.items.map(x => `<li>${esc(x.name)} × ${num(x.qty)} ${[x.size, x.color].filter(Boolean).map(esc).join(" · ")}</li>`).join("")}</ul>
    <p>الإجمالي: <b>${money(o.total)}</b>${o.fee === null ? " + التوصيل" : ""}</p>
    <div class="actions">
      <select aria-label="حالة الطلب">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}"${k === o.status ? " selected" : ""}>${v}</option>`).join("")}</select>
      <a class="button" href="https://wa.me/${waNumber(o.customer.mobile)}" target="_blank" rel="noopener">واتساب</a>
      <button class="button" data-act="delete">حذف</button>
    </div></div>`).join("") || '<p class="empty">لسه مفيش طلبات.</p>';
}

async function loadOrders(button) {
  await run(button, async () => { orders = await DB.listOrders(); renderOrders(); render(); });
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

function openForm(p) {
  const f = $("#productForm");
  f.reset();
  editId = p?.id || "";
  images = [...(p?.images || [])];
  const cats = data.settings.categories.includes(p?.category) || !p?.category ? data.settings.categories : [p.category, ...data.settings.categories];
  f.elements.category.innerHTML = cats.map(c => `<option>${esc(c)}</option>`).join("");
  $("#formTitle").textContent = p ? "تعديل المنتج" : "منتج جديد";
  if (p) {
    for (const k of ["name", "category", "price", "description"]) f.elements[k].value = p[k];
    f.elements.oldPrice.value = p.oldPrice || "";
    f.elements.stock.value = p.stock;
    f.elements.sizes.value = p.sizes.join("، ");
    f.elements.colors.value = p.colors.join("، ");
    for (const k of ["isNew", "soldOut", "hidden"]) f.elements[k].checked = p[k];
  }
  previewImages();
  f.classList.remove("hidden");
  f.scrollIntoView({ behavior: "smooth" });
}

function fillSettings() {
  const f = $("#settingsForm");
  for (const k of TEXT_FIELDS) f.elements[k].value = data.settings[k];
  f.elements.categories.value = data.settings.categories.join("، ");
  pictures = { logo: data.settings.logo, heroImage: data.settings.heroImage };
  previewPictures();
}

async function enter() {
  data = await DB.load(true);
  if (!data.settings.name) return show("welcome");
  show("app");
  $("#demo").classList.toggle("hidden", DB.mode !== "local");
  render();
  fillSettings();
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
  $("#welcome").onsubmit = e => {
    e.preventDefault();
    const f = e.target.elements;
    if (!/^\d{10,15}$/.test(waNumber(f.phone.value))) return toast("رقم الواتساب غير صحيح");
    run(e.submitter, async () => {
      await DB.saveSettings({ ...data.settings, name: f.name.value.trim(), phone: f.phone.value.trim() });
      await enter();
    });
  };
  $("#logout").onclick = async () => { await DB.logout(); location.reload(); };
  $("#copyLink").onclick = async () => {
    const url = new URL("index.html?shop=" + encodeURIComponent(new URLSearchParams(location.search).get("shop") || ""), location.href).href;
    try { await navigator.clipboard.writeText(url); toast("تم نسخ الرابط"); } catch { prompt("رابط الزبائن:", url); }
  };
  $$(".tabs button").forEach(b => b.onclick = () => {
    $$(".tabs button").forEach(x => x.classList.toggle("active", x === b));
    $$("[data-section]").forEach(s => s.classList.toggle("hidden", s.dataset.section !== b.dataset.tab));
    if (b.dataset.tab === "orders") loadOrders();
  });

  $("#newProduct").onclick = () => openForm();
  $("#cancel").onclick = () => $("#productForm").classList.add("hidden");
  $("#adminSearch").oninput = render;
  $("#images").onchange = async e => {
    const input = e.target;
    images.push(...await readImages(input.files, 1100));
    input.value = "";
    previewImages();
  };
  $("#preview").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    const [src] = images.splice(Number(b.dataset.i), 1);
    if (b.dataset.act === "main") images.unshift(src);
    previewImages();
  };
  $("#productForm").onsubmit = e => {
    e.preventDefault();
    const f = e.target.elements;
    const p = {
      id: editId, name: f.name.value.trim(), category: f.category.value,
      price: Number(f.price.value), oldPrice: Number(f.oldPrice.value) || 0, stock: f.stock.value === "" ? "" : Math.max(0, Math.floor(Number(f.stock.value))),
      sizes: split(f.sizes.value), colors: split(f.colors.value), description: f.description.value.trim(),
      images: [...images], isNew: f.isNew.checked, soldOut: f.soldOut.checked, hidden: f.hidden.checked
    };
    if (p.oldPrice && p.oldPrice <= p.price) return toast("السعر قبل الخصم لازم يكون أكبر من السعر");
    run(e.submitter, async () => {
      await DB.saveProduct(p);
      data = await DB.load(true);
      $("#productForm").classList.add("hidden");
      render();
      toast("تم حفظ المنتج");
    });
  };
  $("#list").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    const p = data.products.find(x => x.id === b.closest(".item").dataset.id);
    if (b.dataset.act === "edit") return openForm(p);
    if (b.dataset.act === "delete" && !confirm(`حذف «${p.name}»؟`)) return;
    run(b, async () => {
      if (b.dataset.act === "sold") await DB.saveProduct({ ...p, soldOut: !p.soldOut });
      else {
        await DB.deleteProduct(p);
        if (editId === p.id) $("#productForm").classList.add("hidden");
      }
      data = await DB.load(true);
      render();
      toast("تم الحفظ");
    });
  };

  $("#refreshOrders").onclick = e => loadOrders(e.target);
  $("#orders").onchange = e => {
    const id = e.target.closest(".order").dataset.id;
    run(e.target, async () => { await DB.setOrderStatus(id, e.target.value); data = await DB.load(true); await loadOrders(); toast("تم تحديث الحالة"); });
  };
  $("#orders").onclick = e => {
    const b = e.target.closest("button");
    if (!b || !confirm("حذف الطلب نهائيًا؟")) return;
    run(b, async () => { await DB.deleteOrder(b.closest(".order").dataset.id); await loadOrders(); });
  };

  $$("[data-image]").forEach(input => input.onchange = async () => {
    const key = input.dataset.image;
    const [src] = await readImages(input.files, key === "logo" ? 300 : 1600, key === "logo" ? "image/png" : "image/jpeg");
    input.value = "";
    if (src) { pictures[key] = src; previewPictures(); toast("اضغط «حفظ الإعدادات» لتأكيد الصورة"); }
  });
  $$("[data-preview]").forEach(box => box.onclick = e => { if (e.target.closest("button")) { pictures[box.dataset.preview] = ""; previewPictures(); } });
  $("#settingsForm").onsubmit = e => {
    e.preventDefault();
    const f = e.target.elements, next = { ...data.settings, ...pictures };
    for (const k of TEXT_FIELDS) next[k] = f[k].value.trim();
    next.categories = split(f.categories.value).filter(c => c !== "الكل");
    const bad = next.zones.split("\n").map(l => l.trim()).filter(Boolean).find(l => { const [g, v] = l.split("=").map(x => x.trim()); return !GOVS.includes(g) || !/^\d+$/.test(latinDigits(v)); });
    if (bad) return toast(`راجع السطر: ${bad}`);
    next.zones = latinDigits(next.zones);
    if (!next.name) return toast("اكتب اسم المتجر");
    if (!/^\d{10,15}$/.test(waNumber(next.phone))) return toast("رقم الواتساب غير صحيح");
    if (!next.categories.length) return toast("اكتب قسم واحد على الأقل");
    if (f.password.value && f.password.value.length < 8) return toast("كلمة السر ٨ حروف على الأقل");
    run(e.submitter, async () => {
      await DB.saveSettings(next);
      if (f.password.value) { await DB.changePassword(f.password.value); f.password.value = ""; }
      data = await DB.load(true);
      render();
      fillSettings();
      toast("تم حفظ الإعدادات");
    });
  };

  if (await DB.isLoggedIn()) await enter();
  else show("auth");
}
start().catch(e => { show("auth"); toast("تعذر الاتصال بقاعدة البيانات: " + e.message); });
