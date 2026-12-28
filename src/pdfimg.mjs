// Накладная в PDF → картинка для Telegram-бота (просьба руководителя 28.12.2026: накладные — всегда JPG, прайсы — как есть).
// Рисует PDFium (wasm): index.ts кладёт загрузчик модуля в globalThis.TE_PDFIUM; Telegram из картинки сам делает JPG.
// null — картинкой нельзя (много страниц — будет мелко; шрифта нет внутри и неизвестно, где какая буква): тогда уходит PDF, как раньше.
import { deflateSync } from "node:zlib";
const WASM_URL = "https://cdn.jsdelivr.net/npm/@embedpdf/pdfium@2.15.1/dist/pdfium.wasm";
const MAX = 2560, BEST = 2.4, MIN = 1.7, GAP = 10, PAD = 12, PAGES = 4; // точки PDF → пиксели: мельче MIN — не прочитать
const FONT_BASE = globalThis.TE_FONT_BASE || "https://cdn.jsdelivr.net/gh/Akbar-Thermo/thermo-ai-os@14368c0c822857c2b4bee025818d94870c8f1190/supabase/functions/_shared/fonts/";
let ready = null;
// шрифты, которых нет внутри PDF (Arial, Times из 1С): вместо них — Liberation Sans (те же ширины, что у Arial, есть кириллица)
function sysFonts(P, fonts) {
  const X = P.pdfium, u8 = () => X.HEAPU8, set32 = (p, v) => { const h = u8(); for (let i = 0; i < 4; i++) h[p + i] = (v >>> (8 * i)) & 255; };
  const table = (f, tag) => { // tag 0 — весь файл, иначе таблица TrueType
    if (!tag) return f;
    const v = new DataView(f.buffer, f.byteOffset, f.byteLength), n = v.getUint16(4);
    for (let i = 0; i < n; i++) { const o = 12 + i * 16; if (v.getUint32(o) === tag >>> 0) return f.subarray(v.getUint32(o + 8), v.getUint32(o + 8) + v.getUint32(o + 12)); }
    return null;
  };
  const cb = [
    [() => {}, "vi"], // Release
    [() => {}, "vii"], // EnumFonts
    [(self, weight, italic, charset, pitch, face) => (weight >= 600 || /bold/i.test(X.UTF8ToString(face)) ? 2 : 1), "iiiiiiii"], // MapFont
    [(self, face) => (/bold/i.test(X.UTF8ToString(face)) ? 2 : 1), "iii"], // GetFont
    [(self, h, tag, buf, size) => { const d = table(fonts[h - 1], tag); if (!d) return 0; if (buf && size >= d.length) u8().set(d, buf); return d.length; }, "iiiiii"], // GetFontData
    [(self, h, buf, size) => { const n = h === 2 ? "Liberation Sans Bold" : "Liberation Sans"; if (buf && size > n.length) { for (let i = 0; i < n.length; i++) u8()[buf + i] = n.charCodeAt(i); u8()[buf + n.length] = 0; } return n.length + 1; }, "iiiii"], // GetFaceName
    [() => 204, "iii"], // GetFontCharset — кириллица
    [() => {}, "vii"], // DeleteFont
  ];
  const info = X.wasmExports.malloc(4 + cb.length * 4);
  set32(info, 1); cb.forEach(([f, sig], i) => set32(info + 4 + i * 4, X.addFunction(f, sig)));
  P.FPDF_SetSystemFontInfo(info);
}
async function load() {
  const M = await globalThis.TE_PDFIUM();
  const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error("загрузка " + u.split("/").pop() + ": " + r.status); return r.arrayBuffer(); };
  const [wasm, ...fonts] = await Promise.all([get(WASM_URL), get(FONT_BASE + "LiberationSans-Regular.ttf"), get(FONT_BASE + "LiberationSans-Bold.ttf")]);
  const P = await M.init({ wasmBinary: wasm });
  P.PDFiumExt_Init();
  sysFonts(P, fonts.map((f) => new Uint8Array(f)));
  return P;
}
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function png(w, h, rgb) { // rgb: строки с нулевым байтом фильтра впереди
  const chunk = (type, d) => {
    const o = new Uint8Array(12 + d.length), v = new DataView(o.buffer);
    v.setUint32(0, d.length); for (let i = 0; i < 4; i++) o[4 + i] = type.charCodeAt(i); o.set(d, 8);
    let c = 0xffffffff; for (let i = 4; i < 8 + d.length; i++) c = CRC[(c ^ o[i]) & 255] ^ (c >>> 8);
    v.setUint32(8 + d.length, (c ^ 0xffffffff) >>> 0); return o;
  };
  const ih = new Uint8Array(13), v = new DataView(ih.buffer); v.setUint32(0, w); v.setUint32(4, h); ih[8] = 8; ih[9] = 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ih), chunk("IDAT", new Uint8Array(deflateSync(rgb, { level: 1 }))), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let k = 0; for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}
// шрифта внутри нет и не записано, какой знак какая буква — вместо текста вышла бы каша (обычные Arial/Times из 1С рисуются: sysFonts)
function badFont(P, page) {
  let ext = false;
  const walk = (n, get, deep) => { for (let i = 0; i < n && !ext; i++) { const o = get(i), t = P.FPDFPageObj_GetType(o);
    if (t === 1) { const f = P.FPDFTextObj_GetFont(o); if (f && P.FPDFFont_GetIsEmbedded(f) === 0) ext = true; }
    else if (t === 5 && deep < 5) walk(P.FPDFFormObj_CountObjects(o), (k) => P.FPDFFormObj_GetObject(o, k), deep + 1); } };
  walk(P.FPDFPage_CountObjects(page), (k) => P.FPDFPage_GetObject(page, k), 0);
  if (!ext) return false;
  const tp = P.FPDFText_LoadPage(page), n = P.FPDFText_CountChars(tp); let bad = n === 0;
  for (let i = 0; i < n && !bad; i++) { const c = P.FPDFText_GetUnicode(tp, i); bad = (c < 32 && c !== 9 && c !== 10 && c !== 13) || (c >= 0x7f && c < 0xa0) || (c >= 0xe000 && c < 0xf900) || c >= 0xfffd; }
  P.FPDFText_ClosePage(tp); return bad;
}
// кусок страницы (в точках) → BGRA
function draw(P, page, W, H, s, x, y, w, h, use) {
  const bmp = P.FPDFBitmap_Create(w, h, 0);
  try {
    P.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
    P.FPDF_RenderPageBitmap(bmp, page, -x, -y, Math.round(W * s), Math.round(H * s), 0, 1); // 1 — с пометками (печати, подписи)
    const st = P.FPDFBitmap_GetStride(bmp), b = P.FPDFBitmap_GetBuffer(bmp);
    return use(P.pdfium.HEAPU8.subarray(b, b + st * h), st);
  } finally { P.FPDFBitmap_Destroy(bmp); }
}
export async function pdfPng(bytes) {
  if (!globalThis.TE_PDFIUM) return null;
  ready = ready || load(); let P;
  try { P = await ready; } catch (e) { ready = null; throw e; }
  const ptr = P.pdfium.wasmExports.malloc(bytes.length); P.pdfium.HEAPU8.set(bytes, ptr);
  let doc = 0; const pages = [];
  try {
    doc = P.FPDF_LoadMemDocument(ptr, bytes.length, "");
    const n = doc ? P.FPDF_GetPageCount(doc) : 0;
    if (!n || n > PAGES) { console.log("pdf jpg: страниц", n); return null; }
    for (let i = 0; i < n; i++) {
      const page = P.FPDF_LoadPage(doc, i); if (!page) return null;
      const g = { page, W: P.FPDF_GetPageWidthF(page), H: P.FPDF_GetPageHeightF(page) }; pages.push(g);
      if (badFont(P, page)) { console.log("pdf jpg: текст без шрифта и без таблицы букв"); return null; }
      if (Math.max(g.W, g.H) > 5000) return null;
      const w = Math.ceil(g.W), h = Math.ceil(g.H); // белые поля — долой
      g.box = draw(P, page, g.W, g.H, 1, 0, 0, w, h, (px, st) => {
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const k = y * st + x * 4; if (px[k] < 235 || px[k + 1] < 235 || px[k + 2] < 235) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
        return x1 < 0 ? null : { x: Math.max(0, x0 - PAD), y: Math.max(0, y0 - PAD), w: Math.min(w, x1 + PAD) - Math.max(0, x0 - PAD), h: Math.min(h, y1 + PAD) - Math.max(0, y0 - PAD) };
      });
    }
    const L = pages.filter((g) => g.box); if (!L.length) return null;
    // раскладка: одна под другой или по две в ряд — где крупнее
    let best = null;
    for (const cols of L.length > 1 ? [1, 2] : [1]) {
      let y = 0, W = 0; const at = [];
      for (let i = 0; i < L.length; i += cols) { const row = L.slice(i, i + cols); let x = 0; for (const g of row) { at.push([x, y]); x += g.box.w + GAP; } W = Math.max(W, x - GAP); y += Math.max(...row.map((g) => g.box.h)) + GAP; }
      const H = y - GAP, s = Math.min(BEST, MAX / Math.max(W, H));
      if (!best || s > best.s) best = { s, W, H, at };
    }
    if (best.s < (L.length > 1 ? MIN : 0.9)) { console.log("pdf jpg: будет мелко", L.length); return null; }
    const s = best.s, w = Math.floor(best.W * s), h0 = Math.floor(best.H * s), h = Math.max(h0, Math.ceil(w / 8)), row = 1 + w * 3; // слишком узкую полосу Telegram не берёт
    const out = new Uint8Array(row * h).fill(255); for (let y = 0; y < h; y++) out[y * row] = 0;
    L.forEach((g, i) => {
      const ox = Math.floor(best.at[i][0] * s), oy = Math.floor(best.at[i][1] * s), bw = Math.min(w - ox, Math.floor(g.box.w * s)), bh = Math.min(h - oy, Math.floor(g.box.h * s));
      draw(P, g.page, g.W, g.H, s, Math.round(g.box.x * s), Math.round(g.box.y * s), bw, bh, (px, st) => {
        for (let y = 0; y < bh; y++) { let k = y * st, o = (oy + y) * row + 1 + ox * 3; for (let x = 0; x < bw; x++, k += 4, o += 3) { out[o] = px[k + 2]; out[o + 1] = px[k + 1]; out[o + 2] = px[k]; } }
      });
    });
    return png(w, h, out);
  } finally {
    for (const g of pages) P.FPDF_ClosePage(g.page);
    if (doc) P.FPDF_CloseDocument(doc);
    P.pdfium.wasmExports.free(ptr);
  }
}
