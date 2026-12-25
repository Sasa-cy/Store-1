"use strict";
/* بيشتغل قبل رسم الصفحة: يخفي الشكل الافتراضي ويطبق ألوان المتجر المحفوظة */
(() => {
  const d = document.documentElement;
  d.classList.add("loading");
  setTimeout(() => d.classList.remove("loading"), 30000);
  try {
    const slug = (new URLSearchParams(location.search).get("shop") || "").toLowerCase();
    const s = JSON.parse(localStorage.getItem("shop_cache:" + slug)).s;
    d.dataset.theme = s.theme || "classic"; d.dataset.shape = s.shape || "normal";
    if (/^#[0-9a-f]{6}$/i.test(s.accent)) d.style.setProperty("--accent", s.accent);
  } catch {}
})();
