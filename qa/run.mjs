// Автотест Thermo AI OS на демо-данных: ПК, планшет, телефон.
// Запуск (после `npm run build` с VITE_SUPABASE_URL=https://demo.supabase.co): node qa/run.mjs
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
import { chromium, devices } from "playwright";
import { makeData, BOSS_ID } from "./mock-data.mjs";
const DIST = path.resolve("dist"), OUT = path.resolve("qa-out"); fs.mkdirSync(OUT, { recursive: true });
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
const srv = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]); let f = path.join(DIST, p);
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = fs.existsSync(path.join(f, "index.html")) ? path.join(f, "index.html") : path.join(DIST, "index.html");
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(res);
}).listen(4173);
const BASE = "http://localhost:4173/";

function mockHandler(DB) {
  return async (route) => {
    const req = route.request(), u = new URL(req.url()), m = req.method();
    const seg = u.pathname.replace(/^\/rest\/v1\//, "");
    const json = (status, body, headers = {}) => route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "content-range", ...headers }, body: body === undefined ? "" : JSON.stringify(body) });
    if (m === "OPTIONS") return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    if (!u.pathname.startsWith("/rest/v1/")) return json(404, { message: "not mocked" });
    if (seg.startsWith("rpc/")) return json(404, { code: "PGRST202", message: "Could not find the function " + seg + " in the schema cache" });
    const t = seg; if (!DB[t]) DB[t] = [];
    let rows = DB[t];
    const filt = [];
    for (const [k, v] of u.searchParams) {
      if (["select", "order", "limit", "offset", "or", "columns", "on_conflict"].includes(k)) continue;
      const mm = /^(not\.)?(eq|neq|in|is|gte|lte|gt|lt|ilike)\.(.*)$/.exec(v); if (!mm) continue;
      const [, not, op, val] = mm; filt.push([k, op, val, !!not]);
    }
    const test = (r) => filt.every(([k, op, val, not]) => {
      const x = r[k]; let ok;
      if (op === "eq") ok = String(x) === val; else if (op === "neq") ok = String(x) !== val;
      else if (op === "in") ok = val.replace(/^\(|\)$/g, "").split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(x));
      else if (op === "is") ok = val === "null" ? x == null : String(x) === val;
      else if (op === "gte") ok = x >= val; else if (op === "lte") ok = x <= val; else if (op === "gt") ok = x > val; else if (op === "lt") ok = x < val;
      else if (op === "ilike") ok = String(x || "").toLowerCase().includes(val.replace(/[%*]/g, "").toLowerCase()); else ok = true;
      return not ? !ok : ok;
    });
    if (m === "GET" || m === "HEAD") {
      let list = rows.filter(test);
      const ord = u.searchParams.get("order");
      if (ord) { const [k, dir] = ord.split(",")[0].split("."); list = [...list].sort((a, b) => (String(a[k] ?? "") < String(b[k] ?? "") ? -1 : String(a[k] ?? "") > String(b[k] ?? "") ? 1 : 0) * (dir === "desc" ? -1 : 1)); }
      const total = list.length, off = Number(u.searchParams.get("offset") || 0), lim = u.searchParams.get("limit");
      list = list.slice(off, lim != null ? off + Number(lim) : undefined);
      const cr = (list.length ? off + "-" + (off + list.length - 1) : "*") + "/" + total;
      if (m === "HEAD") return route.fulfill({ status: 200, headers: { "content-range": cr, "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" } });
      return json(200, list, { "content-range": cr });
    }
    let body = null; try { body = req.postDataJSON(); } catch (e) {}
    if (m === "POST") { const arr = (Array.isArray(body) ? body : [body]).map((r) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...r })); DB[t].push(...arr); return json(201, arr); }
    if (m === "PATCH") { const hit = rows.filter(test); hit.forEach((r) => Object.assign(r, body)); return json(200, hit); }
    if (m === "DELETE") { DB[t] = rows.filter((r) => !test(r)); return json(204); }
    return json(405, {});
  };
}

const VIEWS = {
  pc: { viewport: { width: 1440, height: 900 } },
  tablet: { ...devices["iPad (gen 7)"], viewport: { width: 820, height: 1180 } },
  phone: { ...devices["iPhone 13"] },
};
const SECTIONS = [ // [ид, подпись в меню, подвкладка] — названия с декабря 2026: Сводка · Объекты · Товары · …
  ["dash", "Сводка"], ["objects", "Объекты"], ["request", "Объекты", "Новая заявка"], ["usta", "Объекты", "От мастеров"],
  ["products", "Товары"], ["wh", "Товары", "Склад Thermo"], ["suppliers", "Поставщики"], ["masters", "Мастера"],
  ["finance", "Финансы"], ["admin", "Настройки"], ["log", "Настройки", "Журнал"],
];
const report = { at: new Date().toISOString(), views: {} };
const browser = await chromium.launch();
for (const [vn, opts] of Object.entries(VIEWS)) {
  const DB = makeData();
  const ctx = await browser.newContext({ ...opts, locale: "ru-RU" });
  await ctx.route(/demo\.supabase\.co/, mockHandler(DB));
  await ctx.addInitScript((id) => { try { if (!localStorage.getItem("qa:init")) { localStorage.setItem("qa:init", "1"); localStorage.setItem("te:session", id); localStorage.setItem("te:cloud:" + id, "1"); } sessionStorage.setItem("te:cloud:" + id, "1"); const d = new Date(); localStorage.setItem("te_ab_hide", d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0")); } catch (e) {} }, BOSS_ID);
  const page = await ctx.newPage();
  const R = { errors: [], sections: {}, scroll: [] };
  page.on("console", (m) => { if (m.type() === "error") R.errors.push({ where: page.__sec || "boot", text: m.text().slice(0, 400) }); });
  page.on("pageerror", (e) => R.errors.push({ where: page.__sec || "boot", text: "PAGEERROR " + String(e.message || e).slice(0, 400) }));
  await page.goto(BASE); await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/${vn}-00-start.png` });
  // подсказка «Установите на iPhone»: проверить, что не закрывает нижнюю панель, потом убрать и перезагрузить
  R.hint = await page.evaluate(() => { const h = document.querySelector(".ioshint"), n = document.querySelector(".bnav"); if (!h || !n) return { hint: !!h, nav: !!n }; const a = h.getBoundingClientRect(), b = n.getBoundingClientRect(); return { hint: true, nav: true, hintBottom: Math.round(a.bottom), navTop: Math.round(b.top), overlap: a.bottom > b.top + 1 }; });
  await page.evaluate(() => { try { localStorage.setItem("te_ios_hint_off", "1");  } catch (e) {} });
  await page.reload(); await page.waitForTimeout(3000);
  const clickText = async (txt) => {
    const loc = page.locator("button:visible, a:visible", { hasText: txt });
    const n = await loc.count();
    for (let i = 0; i < n; i++) { const el = loc.nth(i); const t = ((await el.innerText().catch(() => "")) || "").trim(); if (t === txt || t.startsWith(txt)) { await el.click({ timeout: 3000 }).catch(() => {}); return true; } }
    return false;
  };
  const touch = vn !== "pc";
  const closeMenu = async () => { const bg = page.locator(".mnav-bg.on"); if (await bg.count()) { await bg.first().click({ position: { x: 5, y: 5 } }).catch(() => {}); await page.waitForTimeout(300); } };
  const openMenu = async () => { for (const s of [".bnav-it:has-text('Меню')", "button.burger:visible"]) { const l = page.locator(s); if (await l.count()) { await l.first().click().catch(() => {}); await page.waitForTimeout(500); return; } } };
  for (const [id, label, sub] of SECTIONS) {
    page.__sec = id;
    let ok;
    if (touch) {
      await closeMenu();
      const bn = page.locator(".bnav-it:visible", { hasText: label });
      if (await bn.count()) { await bn.first().click({ timeout: 3000 }).catch(() => {}); ok = true; }
      else { await openMenu(); const hb = page.locator(".hdr.peek button:visible, .hdr.peek a:visible", { hasText: label }); ok = (await hb.count()) > 0; if (ok) await hb.first().click({ timeout: 3000, force: true }).catch(() => {}); await page.waitForTimeout(700); await closeMenu(); }
    }
    else { ok = await clickText(label); if (!ok) { await openMenu(); ok = await clickText(label); } }
    await page.waitForTimeout(900);
    if (sub) { ok = (await clickText(sub)) || ok; await page.waitForTimeout(900); }
    await page.evaluate(() => window.scrollTo(0, 0));
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, h: document.documentElement.scrollHeight,
      over: [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > document.documentElement.clientWidth + 2 && getComputedStyle(e).position !== "fixed" && !e.closest("[style*='overflow'], .tbl-wrap, .vt-box, .scroll-x"); }).slice(0, 5).map((e) => e.tagName + "." + String(e.className).slice(0, 60)) }));
    const active = await page.evaluate(() => [...document.querySelectorAll(".bnav-it.on, .srail-it.on, .hdr .on, .sec-tabs .on")].map((e) => (e.innerText || "").trim().split("\n")[0]).filter(Boolean).slice(0, 4));
    R.sections[id] = { navOk: ok, active, ...m };
    await page.screenshot({ path: `${OUT}/${vn}-${id}.png` });
  }
  // карточка объекта (для презентации): открыть «Объекты» и первую строку
  page.__sec = "objcard";
  if (touch) { await closeMenu(); const bn = page.locator(".bnav-it:visible", { hasText: "Объекты" }); if (await bn.count()) await bn.first().click().catch(() => {}); }
  else await clickText("Объекты");
  await page.waitForTimeout(800);
  { const st = page.locator(".sec-tabs button:visible", { hasText: "Объекты" }); if (await st.count()) { await st.first().click().catch(() => {}); await page.waitForTimeout(900); } }
  const row = page.locator("tr.clk:visible, .mail-it:visible, .card.clk:visible");
  if (await row.count()) { await row.first().click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(1500); }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${OUT}/${vn}-objcard.png` });
  await page.keyboard.press("Escape"); await page.waitForTimeout(400);
  // «Архив» (закрытые объекты) — для презентации
  page.__sec = "archive";
  { const ab = page.locator("button:visible", { hasText: "Архив" }); if (await ab.count()) { await ab.first().click().catch(() => {}); await page.waitForTimeout(1200); } }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${OUT}/${vn}-archive.png` });
  // правило прокрутки: открыть окно поверх длинной страницы и крутить внутри — страница не должна сдвинуться
  page.__sec = "scroll";
  await clickText("Товары"); await page.waitForTimeout(800);
  const probe = async (name, open) => {
    await page.evaluate(() => window.scrollTo(0, 200)); await page.waitForTimeout(200);
    await open(); await page.waitForTimeout(700);
    const before = await page.evaluate(() => ({ y: window.scrollY, roots: [...document.querySelectorAll(".modal-bg, .npanel, .nwin, .calc, [data-wheel-trap]")].filter((e) => e.getBoundingClientRect().width > 0).length }));
    const box = await page.evaluate(() => { const e = [...document.querySelectorAll(".modal, .npanel, .nwin, .calc, [data-wheel-trap]")].find((x) => x.getBoundingClientRect().width > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 200) }; });
    if (box) {
      if (vn === "pc") { await page.mouse.move(box.x, box.y); for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(40); } for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(40); } }
      else { const cdp = await ctx.newCDPSession(page); for (const dy of [-300, 300, -300]) { await cdp.send("Input.synthesizeScrollGesture", { x: Math.round(box.x), y: Math.round(box.y), yDistance: dy, speed: 1200, gestureSourceType: "touch", repeatCount: 1 }).catch(() => {}); } }
    }
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => window.scrollY);
    R.scroll.push({ name, found: !!box, windows: before.roots, yBefore: before.y, yAfter: after, ok: !box || Math.abs(after - before.y) < 2 });
    await page.screenshot({ path: `${OUT}/${vn}-scroll-${name}.png` });
    await page.keyboard.press("Escape"); await page.waitForTimeout(300); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  };
  await probe("search", async () => { await page.keyboard.press("Control+k"); });
  await probe("notes", async () => { if (!(await clickText("Заметки"))) { await openMenu(); await clickText("Заметки"); } });
  await probe("calc", async () => { if (!(await clickText("Калькулятор"))) await page.keyboard.press("Alt+x"); });
  report.views[vn] = R;
  await ctx.close();
}
await browser.close(); srv.close();
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify(Object.fromEntries(Object.entries(report.views).map(([k, v]) => [k, { errors: v.errors.length, scrollBad: v.scroll.filter((s) => !s.ok).length, navMiss: Object.entries(v.sections).filter(([, s]) => !s.navOk).map(([s]) => s), overflow: Object.entries(v.sections).filter(([, s]) => s.sw > s.cw + 2).map(([s]) => s) }]))));
