// Картинка «Лист доставки» (как Excel программы) — её Thermo Engineering_bot шлёт поставщику вместо текста заказа.
// SVG собирается здесь, в PNG рисует resvg (wasm): index.ts кладёт модуль в globalThis.TE_RESVG.
// Шрифт PT Serif (OFL) — из репозитория, ссылка закреплена на коммит.
const FONT_BASE = "https://cdn.jsdelivr.net/gh/Akbar-Thermo/thermo-ai-os@d9485c4dabd8a35d31fcdc82beb25368814bbffa/supabase/functions/_shared/fonts/";
const WASM_URL = "https://cdn.jsdelivr.net/npm/@resvg/resvg-wasm@2.6.2/index_bg.wasm";
const W = 820, PAD = 6;
const COLS = [44, 418, 125, 70, 56, 107]; // №, Наименование, Бренд, Кол-во, Ед., Получено ✓
const GRID = "#d9d9d9", LINE = "#000", RED = "#c00000";
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// перенос по словам: примерно 7 px на букву при 14 px
export function wrap(s, px) {
  const max = Math.max(4, Math.floor(px / 7.2)), out = [];
  let cur = "";
  for (const w of String(s || "").split(/\s+/).filter(Boolean)) {
    if (!cur) cur = w; else if ((cur + " " + w).length <= max) cur += " " + w; else { out.push(cur); cur = w; }
    while (cur.length > max) { out.push(cur.slice(0, max)); cur = cur.slice(max); }
  }
  if (cur) out.push(cur);
  return out.length ? out.slice(0, 3) : [""];
}
const fmtQty = (n) => { const v = Number(n) || 0; return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100).replace(".", ","); };
// spec: { title, info: [строки], section, supplier, rows: [{ name, brand, qty, unit }] }
export function ordSheetSvg(spec) {
  const els = [];
  let y = 0;
  const t = (x, yy, s, o = {}) => els.push(`<text x="${x}" y="${yy}"${o.anchor ? ` text-anchor="${o.anchor}"` : ""} font-size="${o.size || 14}"${o.bold ? ' font-weight="bold"' : ""}${o.italic ? ' font-style="italic"' : ""} fill="${o.fill || "#000"}">${esc(s)}</text>`);
  const hl = (yy, c = GRID, x1 = 0, x2 = W) => els.push(`<line x1="${x1}" y1="${yy}" x2="${x2}" y2="${yy}" stroke="${c}" stroke-width="1"/>`);
  const vl = (x, y1, y2, c = GRID) => els.push(`<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="${c}" stroke-width="1"/>`);
  const xs = COLS.reduce((a, w) => (a.push(a[a.length - 1] + w), a), [0]);
  // шапка
  t(W / 2, 44, "Thermo Engineering", { size: 40, italic: true, fill: RED, anchor: "middle" }); y = 58; hl(y);
  const line = (s, h, o) => { t(PAD, y + h - 7, s, o); y += h; hl(y); };
  line(spec.title, 28, { size: 18, bold: true });
  for (const s of spec.info || []) line(s, 22, { size: 14 });
  y += 22; hl(y); // пустая строка с сеткой
  const gridTop = y - 22;
  for (const x of xs.slice(1, -1)) vl(x, gridTop, y);
  if (spec.section) line(spec.section, 22, { size: 14, bold: true });
  if (spec.supplier) line("Поставщик: " + spec.supplier, 22, { size: 14, bold: true });
  // таблица
  const tTop = y, HEAD = 24;
  els.push(`<rect x="0" y="${y}" width="${W}" height="${HEAD}" fill="#e7e6e6"/>`);
  ["№", "Наименование", "Бренд", "Кол-во", "Ед.", "Получено"].forEach((h, i) => t(xs[i] + COLS[i] / 2 - (i === 5 ? 8 : 0), y + 17, h, { size: 14, bold: true, anchor: "middle" }));
  // «✓» в шрифте нет — галочка линией
  { const cx = xs[5] + COLS[5] / 2 + 38, cy = y + 12; els.push(`<path d="M${cx - 5} ${cy} L${cx - 1.5} ${cy + 4} L${cx + 5} ${cy - 5}" fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`); }
  y += HEAD; hl(y, LINE);
  (spec.rows || []).forEach((r, k) => {
    const nm = wrap(r.name, COLS[1] - 2 * PAD), br = wrap(r.brand, COLS[2] - 2 * PAD).slice(0, nm.length);
    const h = 22 + (nm.length - 1) * 17;
    t(xs[0] + COLS[0] / 2, y + 16, k + 1, { anchor: "middle" });
    nm.forEach((s, j) => t(xs[1] + PAD, y + 16 + j * 17, s));
    br.forEach((s, j) => t(xs[2] + PAD, y + 16 + j * 17, s));
    t(xs[4] - PAD - 14, y + 16, fmtQty(r.qty), { anchor: "end" });
    t(xs[4] + COLS[4] / 2, y + 16, r.unit || "шт", { anchor: "middle" });
    y += h; hl(y, LINE);
  });
  // рамка таблицы
  els.push(`<rect x="0.5" y="${tTop + 0.5}" width="${W - 1}" height="${y - tTop}" fill="none" stroke="${LINE}" stroke-width="1"/>`);
  for (const x of xs.slice(1, -1)) vl(x, tTop, y, LINE);
  hl(tTop, LINE);
  y += 22; hl(y); for (const x of xs.slice(1, -1)) vl(x, y - 22, y);
  const H = y + 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="PT Serif"><rect width="${W}" height="${H}" fill="#fff"/>${els.join("")}</svg>`;
}
let ready = null;
async function load() {
  const R = globalThis.TE_RESVG;
  if (!R) throw new Error("resvg нет");
  const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error("загрузка " + u.split("/").pop() + ": " + r.status); return new Uint8Array(await r.arrayBuffer()); };
  const [, ...fonts] = await Promise.all([R.initWasm(fetch(WASM_URL)), get(FONT_BASE + "PT_Serif-Web-Regular.ttf"), get(FONT_BASE + "PT_Serif-Web-Bold.ttf"), get(FONT_BASE + "PT_Serif-Web-Italic.ttf")]);
  return { R, fonts };
}
// PNG (2×) или null, если нарисовать не вышло — тогда бот шлёт заказ текстом
export async function ordSheetPng(spec) {
  try {
    if (!ready) ready = load().catch((e) => { ready = null; throw e; });
    const { R, fonts } = await ready;
    const r = new R.Resvg(ordSheetSvg(spec), { font: { fontBuffers: fonts, defaultFontFamily: "PT Serif", loadSystemFonts: false }, fitTo: { mode: "zoom", value: 2 } });
    return r.render().asPng();
  } catch (e) { console.error("ord sheet png:", e && e.message); return null; }
}
