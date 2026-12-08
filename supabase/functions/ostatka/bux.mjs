// AI-бухгалтер в боте остатка: обычный текст / фото чека / PDF → Claude Haiku 5.5 с инструментами.
//   касса (kirim/chiqim) — таблица bux_ledger; отчёт и Excel; акт сверки по счёт-фактурам + кассе;
//   вопросы по налогам (веб-поиск, если включён у ключа); документы Word (.docx).
// Лимит расходов ИИ — общий с ботом «tg» (requests: te_tg → lines.ai.limit, расход — te_tgai).
// Без сети: tg / upload / db / fetchImpl передаются снаружи (index.js или тест).
import * as C from "./core.mjs";
import { aiCost } from "../../../api/_lib/ai.mjs";

const API = "https://api.anthropic.com/v1/messages";
const CFG = "te_tg", AIU = "te_tgai";
const MEM_TTL = 6 * 3600e3, MEM_N = 10;
const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100, r4 = (x) => Math.round((Number(x) || 0) * 1e4) / 1e4;
export const tashkentDay = (d = new Date()) => new Date(d.getTime() + 5 * 36e5).toISOString().slice(0, 10);
const cur = (c) => (c === "USD" ? "$" : "so'm");
const fmt = (x, c) => (c === "USD" ? "$" + r2(x).toLocaleString("en-US") : C.money(x) + " so'm");
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const norm = (s) => C.shortName(s).toLowerCase().replace(/ё/g, "е").replace(/["'«»`ʻʼ‘’]/g, "").replace(/\s+/g, " ").trim();

const SYSTEM = `Sen Thermo kompaniyasining AI buxgalter yordamchisisan (Telegram bot). Thermo — O'zbekistonda isitish tizimlari (kotyol, teplovoy nasos) sotadi va o'rnatadi. Valyuta asosan so'm.
Qoidalar:
- Foydalanuvchi pul harakatini aytsa ("500 ming naqd tushdi", "ustaga 2 mln berdim", "svetga 350 000 to'ladim") — kassa_yoz bilan yoz. "ming" = 1 000, "mln"/"million" = 1 000 000, "$"/"dollar" = USD. Summa yoki kirim/chiqim aniq bo'lmasa — yozmasdan qisqa so'ra. Bir xabarda bir nechta harakat bo'lsa — har birini alohida yoz. Sana aytilmasa — bugun.
- Rasm yoki PDF (chek, kvitansiya, to'lov) bo'lsa — undagi summa, sana, kimga/kimdan ekanini o'qib, kassa_yoz bilan yoz; o'qib bo'lmasa — ayt.
- Kassa qoldig'i, oylik xarajat, kategoriyalar haqida so'rasa — kassa_hisobot yoki kassa_royxat.
- Fakturalar (prixod/rasxod) bo'yicha savol — faktura_hisobot. Akt sverka so'rasa — akt_sverka (Excel fayl yuboradi).
- Shartnoma, ishonchnoma, akt, xat, buyruq, tushuntirish xati kabi hujjat so'rasa — hujjat_yasash bilan Word fayl tayyorla. Rekvizitlar noma'lum bo'lsa "________" qoldir, o'ylab topma.
- Soliq va buxgalteriya savollari (QQS, aylanmadan soliq, foyda solig'i, JShDS, INPS, hisobot muddatlari, ESF, Didox): qisqa va aniq javob ber. Stavka, muddat yoki modda raqamini aytishdan oldin imkon bo'lsa web_search bilan soliq.uz, lex.uz, buxgalter.uz dan tekshir. Ishonching komil bo'lmasa — shuni ochiq ayt, o'ylab topma. "Qachondan beri amal qiladi" kabi tarixni faqat manbada ko'rsangina ayt. Muhim qarorlar uchun "soliq.uz yoki buxgalter bilan tekshiring" deb qo'sh.
- Suhbat tarixidagi [ishlatilgan: ...] — o'sha javobda qaysi funksiyalar (masalan web_search) haqiqatan ishlatilganini bildiradi. Foydalanuvchi so'ramasa, oldingi javoblaringni qayta ko'rib chiqma va uzr so'rama — faqat yangi xabarga javob ber.
- O'chirish so'ralsa: /kochir <raqam> buyrug'ini ayt (o'zing o'chirmaysan).
- Javob tili — foydalanuvchi qaysi tilda yozsa (odatda o'zbekcha lotin). Qisqa yoz, oddiy matn: markdown, ** yoki # ishlatma. Summalarni bo'sh joy bilan yoz: 1 250 000 so'm.`;

const TOOLS = [
  { name: "kassa_yoz", description: "Kassaga bitta pul harakatini yozish (kirim — pul tushdi, chiqim — pul ketdi).",
    input_schema: { type: "object", properties: {
      kind: { type: "string", enum: ["kirim", "chiqim"] },
      amount: { type: "number", description: "Summa, musbat son (so'mda yoki dollarda)" },
      currency: { type: "string", enum: ["UZS", "USD"] },
      method: { type: "string", enum: ["naqd", "karta", "bank", "boshqa"] },
      category: { type: "string", description: "Masalan: savdo, mijoz to'lovi, tovar xaridi, usta haqi, maosh, ijara, kommunal, transport, soliq, boshqa" },
      counterparty: { type: "string", description: "Kimdan / kimga (mijoz, firma, usta ismi), bo'lsa" },
      note: { type: "string" },
      date: { type: "string", description: "YYYY-MM-DD, aytilmasa bo'sh" },
    }, required: ["kind", "amount"] } },
  { name: "kassa_hisobot", description: "Davr bo'yicha kassa hisoboti: kirim, chiqim, kategoriyalar, to'lov turi va umumiy qoldiq. Davr aytilmasa — joriy oy.",
    input_schema: { type: "object", properties: { from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" } } } },
  { name: "kassa_royxat", description: "Kassa yozuvlari ro'yxati (raqami bilan) — qidirish yoki tekshirish uchun.",
    input_schema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, kind: { type: "string", enum: ["kirim", "chiqim"] }, search: { type: "string", description: "Kategoriya, kontragent yoki izohdan so'z" } } } },
  { name: "faktura_hisobot", description: "Yuklangan hisob-fakturalar (prixod — bizga kelgan, rasxod — biz sotgan) bo'yicha kontragentlar kesimida summa.",
    input_schema: { type: "object", properties: { counterparty: { type: "string" }, from: { type: "string" }, to: { type: "string" } } } },
  { name: "akt_sverka", description: "Kontragent bilan akt sverka: fakturalar + kassa to'lovlari, saldo. Excel fayl chatga yuboriladi.",
    input_schema: { type: "object", properties: { counterparty: { type: "string", description: "Firma nomidan bir qismi" }, from: { type: "string" }, to: { type: "string" } }, required: ["counterparty"] } },
  { name: "hujjat_yasash", description: "Word (.docx) hujjat tayyorlab chatga yuborish. Hujjat matnini to'liq va rasmiy uslubda yoz.",
    input_schema: { type: "object", properties: {
      filename: { type: "string", description: "Fayl nomi, kengaytmasiz, lotincha, masalan Shartnoma_Thermo" },
      blocks: { type: "array", description: "Hujjat qismlari ketma-ket", items: { type: "object", properties: {
        type: { type: "string", enum: ["h", "p", "table"] }, text: { type: "string" },
        align: { type: "string", enum: ["left", "center", "right", "both"] }, bold: { type: "boolean" },
        rows: { type: "array", items: { type: "array", items: { type: "string" } }, description: "Faqat table uchun; birinchi qator — sarlavha" },
      }, required: ["type"] } },
    }, required: ["filename", "blocks"] } },
];
const WEB = { type: "web_search_20250305", name: "web_search", max_uses: 3 };

export function makeBux({ db, tg, upload, key, model = "claude-haiku-5-5", fetchImpl = globalThis.fetch, now = () => new Date(), web = true }) {
  key = String(key || "").trim();
  const send = (chat, text) => tg("sendMessage", { chat_id: chat, text: String(text).slice(0, 4000), disable_web_page_preview: true });
  const sendLong = async (chat, text) => { text = String(text || "").trim() || "…"; for (let i = 0; i < text.length; i += 4000) await send(chat, text.slice(i, i + 4000)); };
  const who = (u) => [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || String(u.id);
  let webOn = web;

  // ---------------------------------------------------------------- лимит расходов (общий с ботом «tg»)
  async function budget() {
    const cfg = (await db.cfg(CFG)) || {}, a = cfg.ai || {}, lim = Number(a.limit);
    const limit = a.limit == null || a.limit === "" || !(lim >= 0) ? 10 : lim;
    const u = (await db.cfg(AIU)) || {}, month = tashkentDay(now()).slice(0, 7);
    const spent = u.month === month ? Number(u.usd) || 0 : 0;
    return { limit, spent, ok: spent < limit };
  }
  async function spend(usd) {
    if (!(usd > 0)) return;
    try {
      const month = tashkentDay(now()).slice(0, 7), old = (await db.cfg(AIU)) || {};
      const prev = old.month && old.month !== month ? Object.fromEntries(Object.entries({ ...(old.prev || {}), [old.month]: r4(old.usd) }).slice(-6)) : old.prev || {};
      const c = old.month === month ? old : { month, usd: 0, claude: 0, speech: 0, calls: 0, sec: 0, chars: 0, users: {}, prev };
      await db.setCfg(AIU, { ...c, usd: r4((c.usd || 0) + usd), claude: r4((c.claude || 0) + usd), calls: (c.calls || 0) + 1, at: now().toISOString() });
    } catch (e) { console.error("bux spend:", e && e.message); }
  }

  // ---------------------------------------------------------------- касса
  function period(a = {}) {
    const today = tashkentDay(now());
    const from = isDay(a.from) ? a.from : today.slice(0, 8) + "01", to = isDay(a.to) ? a.to : today;
    return { from, to };
  }
  function totals(rows) {
    const t = {};
    for (const r of rows) {
      const c = r.currency || "UZS", x = (t[c] ||= { kirim: 0, chiqim: 0, cat: {}, met: {} }), v = Number(r.amount) || 0;
      x[r.kind] += v;
      const ck = (r.kind === "kirim" ? "+ " : "− ") + (r.category || "boshqa");
      x.cat[ck] = (x.cat[ck] || 0) + v;
      const mk = (r.method || "boshqa") + " " + r.kind;
      x.met[mk] = (x.met[mk] || 0) + v;
    }
    return t;
  }
  async function balanceText(chatId) {
    const all = await db.ledger(chatId, {});
    const t = totals(all);
    const cs = Object.keys(t);
    if (!cs.length) return "Kassa bo'sh.";
    return cs.map((c) => `Kassa qoldig'i (${c}): ${fmt(t[c].kirim - t[c].chiqim, c)}`).join("\n");
  }
  async function report(chatId, a) {
    const { from, to } = period(a);
    const rows = await db.ledger(chatId, { from, to });
    const out = [`Davr: ${C.ruDate(from)} — ${C.ruDate(to)}, ${rows.length} ta yozuv`];
    for (const [c, x] of Object.entries(totals(rows))) {
      out.push(`${c}: kirim ${fmt(x.kirim, c)}, chiqim ${fmt(x.chiqim, c)}, farq ${fmt(x.kirim - x.chiqim, c)}`);
      for (const [k, v] of Object.entries(x.cat).sort((p, q) => q[1] - p[1])) out.push(`  ${k}: ${fmt(v, c)}`);
      for (const [k, v] of Object.entries(x.met)) out.push(`  [${k}] ${fmt(v, c)}`);
    }
    out.push(await balanceText(chatId));
    return out.join("\n");
  }
  const line = (r) => `#${r.id} ${C.ruDate(r.op_date)} ${r.kind === "kirim" ? "➕" : "➖"} ${fmt(r.amount, r.currency)} ${r.method || ""} · ${r.category || "boshqa"}${r.counterparty ? " · " + r.counterparty : ""}${r.note ? " · " + r.note : ""}`;

  async function addEntry(msg, a) {
    const amount = r2(a.amount);
    if (!(amount > 0)) return "Xato: summa noto'g'ri";
    if (!["kirim", "chiqim"].includes(a.kind)) return "Xato: kirim yoki chiqim emas";
    const row = {
      chat_id: msg.chat.id, kind: a.kind, amount, currency: a.currency === "USD" ? "USD" : "UZS",
      method: ["naqd", "karta", "bank", "boshqa"].includes(a.method) ? a.method : null,
      category: String(a.category || "").slice(0, 60) || null, counterparty: String(a.counterparty || "").slice(0, 120) || null,
      note: String(a.note || "").slice(0, 300) || null, op_date: isDay(a.date) ? a.date : tashkentDay(now()), user_name: who(msg.from),
    };
    const saved = await db.ledgerAdd(row);
    return "Yozildi: " + line(saved);
  }

  // ---------------------------------------------------------------- фактуры и акт сверки
  async function invoiceSummary(chatId, a) {
    const q = norm(a.counterparty || "");
    const invs = (await db.invoices(chatId)).filter((i) => i.kind && (!isDay(a.from) || i.date >= a.from) && (!isDay(a.to) || i.date <= a.to));
    const by = new Map();
    for (const i of invs) {
      const cp = i.kind === "prixod" ? i.supplier : i.buyer;
      if (q && !norm(cp).includes(q)) continue;
      const k = i.kind + "|" + C.shortName(cp), x = by.get(k) || { kind: i.kind, cp: C.shortName(cp), n: 0, sum: 0, last: "" };
      x.n++; x.sum += Number(i.total) || 0; if (i.date > x.last) x.last = i.date;
      by.set(k, x);
    }
    if (!by.size) return invs.length ? "Bu kontragent bo'yicha faktura topilmadi." : "Hali faktura yuklanmagan.";
    return [...by.values()].sort((p, q2) => q2.sum - p.sum).slice(0, 40)
      .map((x) => `${x.kind === "prixod" ? "PRIXOD (bizga)" : "RASXOD (biz sotdik)"} · ${x.cp}: ${x.n} ta, ${C.money(x.sum)} so'm, oxirgisi ${C.ruDate(x.last)}`).join("\n");
  }

  async function aktSverka(msg, a) {
    const chatId = msg.chat.id, q = norm(a.counterparty || "");
    if (q.length < 2) return "Kontragent nomini aniqroq ayting.";
    const invs = (await db.invoices(chatId)).filter((i) => i.kind && norm(i.kind === "prixod" ? i.supplier : i.buyer).includes(q));
    const pays = (await db.ledger(chatId, {})).filter((r) => (r.currency || "UZS") === "UZS" && r.counterparty && norm(r.counterparty).includes(q));
    const names = [...new Set(invs.map((i) => C.shortName(i.kind === "prixod" ? i.supplier : i.buyer)))];
    if (names.length > 1) return "Bir nechta firma mos keldi, qaysi biri? " + names.slice(0, 10).join("; ");
    if (!invs.length && !pays.length) return "Bu nom bo'yicha faktura ham, kassa to'lovi ham topilmadi.";
    const name = names[0] || pays[0].counterparty;
    const from = isDay(a.from) ? a.from : null, to = isDay(a.to) ? a.to : tashkentDay(now());
    // Debet (ularning bizga qarzi oshadi): biz sotgan fakturalar (rasxod), biz bergan pul (chiqim).
    // Kredit: bizga kelgan fakturalar (prixod), ulardan tushgan pul (kirim).
    const ops = [
      ...invs.map((i) => ({ date: i.date, doc: `Hisob-faktura №${i.number} (${i.kind === "rasxod" ? "biz sotdik" : "bizga keldi"})`, d: i.kind === "rasxod" ? Number(i.total) : 0, c: i.kind === "prixod" ? Number(i.total) : 0 })),
      ...pays.map((r) => ({ date: r.op_date, doc: `To'lov #${r.id} ${r.method || ""} ${r.note || ""}`.trim(), d: r.kind === "chiqim" ? Number(r.amount) : 0, c: r.kind === "kirim" ? Number(r.amount) : 0 })),
    ].filter((o) => o.date <= to).sort((p, q2) => p.date.localeCompare(q2.date));
    const before = from ? ops.filter((o) => o.date < from) : [], inside = from ? ops.filter((o) => o.date >= from) : ops;
    const open = r2(before.reduce((s, o) => s + o.d - o.c, 0));
    const D = r2(inside.reduce((s, o) => s + o.d, 0)), K = r2(inside.reduce((s, o) => s + o.c, 0)), close = r2(open + D - K);
    const M = (v) => (v ? { v: r2(v), s: 3 } : null), H = (v) => ({ v, s: 2 });
    const sideText = (x) => (Math.abs(x) < 0.01 ? "qarz yo'q" : x > 0 ? `${name} bizga qarzdor: ${C.money(x)} so'm` : `Biz ${name} ga qarzdormiz: ${C.money(-x)} so'm`);
    const rows = [
      [{ v: `AKT SVERKA: Thermo va ${name}`, s: 1 }],
      [`Davr: ${from ? C.ruDate(from) : "boshidan"} — ${C.ruDate(to)}`],
      null,
      ["Sana", "Hujjat", "Debet", "Kredit"].map(H),
      [null, { v: "Boshlang'ich saldo", s: 1 }, open > 0 ? M(open) : null, open < 0 ? M(-open) : null],
      ...inside.map((o) => [{ d: o.date }, o.doc, M(o.d), M(o.c)]),
      [null, { v: "Davr aylanmasi", s: 1 }, { v: D, s: 5 }, { v: K, s: 5 }],
      [null, { v: "Yakuniy saldo", s: 1 }, close > 0 ? { v: close, s: 5 } : null, close < 0 ? { v: -close, s: 5 } : null],
      null,
      [null, sideText(close)],
      null,
      ["Debet — ularning bizga qarzi oshadi (biz sotgan tovar, biz bergan pul). Kredit — kamayadi (bizga kelgan tovar, ulardan tushgan pul)."],
      ["Faqat botga yuklangan fakturalar va kassaga yozilgan so'mdagi to'lovlar hisobga olingan."],
      null,
      ["Thermo: ________________", null, `${name}: ________________`],
    ];
    await upload("sendDocument", { chat_id: chatId, caption: `Akt sverka — ${name}` },
      { field: "document", bytes: C.writeSheets([{ name: "Akt sverka", rows, widths: [12, 60, 18, 18] }]), name: `Akt_sverka_${name.replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 40)}.xlsx`, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    return `Excel yuborildi. ${inside.length} ta operatsiya, debet ${C.money(D)}, kredit ${C.money(K)}, yakuniy saldo: ${sideText(close)}. (Faqat yuklangan fakturalar va kassadagi to'lovlar asosida.)`;
  }

  async function makeDoc(msg, a) {
    const blocks = Array.isArray(a.blocks) ? a.blocks : [];
    if (!blocks.length) return "Xato: hujjat bo'sh";
    const fname = String(a.filename || "Hujjat").replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 60) || "Hujjat";
    await upload("sendDocument", { chat_id: msg.chat.id, caption: "📄 " + fname + ".docx" },
      { field: "document", bytes: C.writeDocx(blocks), name: fname + ".docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    return "Word fayl chatga yuborildi.";
  }

  async function runTool(msg, name, a) {
    const chatId = msg.chat.id;
    switch (name) {
      case "kassa_yoz": return addEntry(msg, a);
      case "kassa_hisobot": return report(chatId, a);
      case "kassa_royxat": {
        const { from, to } = period(a.from || a.to ? a : { from: "2000-01-01" });
        let rows = await db.ledger(chatId, { from, to });
        if (a.kind) rows = rows.filter((r) => r.kind === a.kind);
        if (a.search) { const s = String(a.search).toLowerCase(); rows = rows.filter((r) => [r.category, r.counterparty, r.note].join(" ").toLowerCase().includes(s)); }
        return rows.length ? rows.slice(-50).map(line).join("\n") + (rows.length > 50 ? `\n(oxirgi 50 tasi, jami ${rows.length})` : "") : "Yozuv topilmadi.";
      }
      case "faktura_hisobot": return invoiceSummary(chatId, a);
      case "akt_sverka": return aktSverka(msg, a);
      case "hujjat_yasash": return makeDoc(msg, a);
      default: return "Bunday funksiya yo'q";
    }
  }

  // ---------------------------------------------------------------- Claude
  async function call(body) {
    const r = await fetchImpl(API, { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ model, ...body }) });
    const j = await r.json().catch(() => null);
    if (!r.ok) { const e = new Error("AI " + r.status + (j && j.error && j.error.message ? ": " + j.error.message : "")); e.status = r.status; throw e; }
    return j;
  }
  async function converse(msg, userContent) {
    const chatId = msg.chat.id;
    const chat = (await db.chat(chatId)) || { chat_id: chatId };
    const mem = (Array.isArray(chat.bux_mem) ? chat.bux_mem : []).filter((m) => Date.now() - Date.parse(m.at || 0) < MEM_TTL).slice(-MEM_N);
    const msgs = [];
    for (const m of mem) { // история — только текст, роли по очереди
      if (msgs.length && msgs[msgs.length - 1].role === m.role) msgs[msgs.length - 1].content += "\n" + m.text;
      else msgs.push({ role: m.role, content: m.text });
    }
    if (msgs.length && msgs[0].role !== "user") msgs.shift();
    if (msgs.length && msgs[msgs.length - 1].role === "user") msgs.pop();
    msgs.push({ role: "user", content: userContent });
    const system = [
      { type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } },
      { type: "text", text: `Bugun: ${tashkentDay(now())}. Foydalanuvchi: ${who(msg.from)}.` },
    ];
    let usd = 0, text = "";
    const used = {};
    try {
      for (let turn = 0; turn < 8; turn++) {
        const tools = webOn ? [...TOOLS, WEB] : TOOLS;
        let j;
        try { j = await call({ max_tokens: 3000, system, messages: msgs, tools }); }
        catch (e) {
          if (webOn && e.status === 400 && /web_search|tool/i.test(e.message)) { webOn = false; turn--; continue; } // веб-поиск не включён у ключа
          throw e;
        }
        usd += aiCost(model, j.usage);
        if (j.usage && j.usage.server_tool_use && j.usage.server_tool_use.web_search_requests) usd += j.usage.server_tool_use.web_search_requests * 0.01;
        const content = j.content || [];
        const calls = content.filter((c) => c.type === "tool_use");
        for (const c of content) if (c.type === "tool_use" || c.type === "server_tool_use") used[c.name] = (used[c.name] || 0) + 1;
        if (j.stop_reason === "pause_turn") { msgs.push({ role: "assistant", content }); continue; }
        if (j.stop_reason !== "tool_use" || !calls.length) { text = content.filter((c) => c.type === "text").map((c) => c.text).join("").trim(); break; }
        msgs.push({ role: "assistant", content });
        const results = [];
        for (const c of calls) {
          let out;
          try { out = await runTool(msg, c.name, c.input || {}); } catch (e) { out = "Xato: " + String((e && e.message) || e).slice(0, 300); }
          results.push({ type: "tool_result", tool_use_id: c.id, content: String(out ?? "").slice(0, 12000) });
        }
        msgs.push({ role: "user", content: results });
      }
    } finally { await spend(usd); }
    text = text.replace(/\*\*|__|^#+\s*/gm, "") || "Bajarildi.";
    const said = typeof userContent === "string" ? userContent : userContent.filter((b) => b.type === "text").map((b) => b.text).join(" ") + " [fayl]";
    const fresh = (await db.chat(chatId)) || chat;
    await db.saveChat({ ...fresh, chat_id: chatId, bux_mem: [...mem, { role: "user", text: said.slice(0, 1500), at: now().toISOString() }, { role: "assistant", text: (Object.keys(used).length ? `[ishlatilgan: ${Object.entries(used).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(", ")}] ` : "[ishlatilgan: hech narsa] ") + text.slice(0, 1500), at: now().toISOString() }].slice(-MEM_N) });
    return text;
  }

  async function guard(msg) {
    if (!key) { await send(msg.chat.id, "AI ulanmagan (ANTHROPIC_API_KEY yo'q). Fakturalar ishlayveradi: /start"); return false; }
    const b = await budget();
    if (!b.ok) { await send(msg.chat.id, `⚠️ AI'ning oylik limiti tugadi ($${b.limit}). Rahbar dasturda oshirishi mumkin: Аккаунты → Telegram-бот. Buyruqlar ishlayveradi: /kassa, /ostatka`); return false; }
    return true;
  }
  const typing = (chatId) => tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});

  // ---------------------------------------------------------------- вход
  async function text(msg) {
    if (!(await guard(msg))) return;
    await typing(msg.chat.id);
    await sendLong(msg.chat.id, await converse(msg, String(msg.text || "").slice(0, 6000)));
  }
  // bytes + mime: фото чека, скриншот перевода, PDF
  async function media(msg, bytes, mime, name) {
    if (!(await guard(msg))) return;
    if (bytes.length > 4.5e6) return send(msg.chat.id, "❌ Fayl juda katta (4.5 MB gacha).");
    await typing(msg.chat.id);
    let b64 = "";
    for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    b64 = btoa(b64);
    const block = mime === "application/pdf" ? { type: "document", source: { type: "base64", media_type: mime, data: b64 } } : { type: "image", source: { type: "base64", media_type: mime, data: b64 } };
    const cap = String(msg.caption || "").trim() || "Bu faylni o'qi: to'lov yoki chek bo'lsa kassaga yoz, boshqa hujjat bo'lsa qisqacha nima ekanini ayt.";
    await sendLong(msg.chat.id, await converse(msg, [block, { type: "text", text: (name ? `[${name}] ` : "") + cap }]));
  }

  async function cmdKassa(msg) {
    const chatId = msg.chat.id, today = tashkentDay(now());
    const month = await db.ledger(chatId, { from: today.slice(0, 8) + "01", to: today });
    const all = await db.ledger(chatId, {});
    const out = [await balanceText(chatId), ""];
    for (const [c, x] of Object.entries(totals(month))) out.push(`Shu oy (${c}): kirim ${fmt(x.kirim, c)}, chiqim ${fmt(x.chiqim, c)}`);
    if (all.length) out.push("", "Oxirgi yozuvlar:", ...all.slice(-10).map(line));
    out.push("", "Yozish uchun oddiy yozing: «500 ming naqd tushdi, Karimovdan». Excel: /hisobot · O'chirish: /kochir 12");
    await sendLong(chatId, out.join("\n"));
  }
  async function cmdHisobot(msg, arg) {
    const chatId = msg.chat.id, m = String(arg || "").trim().match(/^(\d{4})-(\d{1,2})$/) || String(arg || "").trim().match(/^(\d{1,2})[./](\d{4})$/);
    let ym = tashkentDay(now()).slice(0, 7);
    if (m) ym = m[1].length === 4 ? `${m[1]}-${m[2].padStart(2, "0")}` : `${m[2]}-${m[1].padStart(2, "0")}`;
    const last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
    const from = ym + "-01", to = ym + "-" + String(last).padStart(2, "0");
    const rows = await db.ledger(chatId, { from, to });
    if (!rows.length) return send(chatId, `${ym}: kassada yozuv yo'q.`);
    const H = (v) => ({ v, s: 2 }), M = (v) => ({ v: r2(v), s: 3 });
    const list = [[{ v: `KASSA — ${ym}`, s: 1 }], ["#", "Sana", "Kirim", "Chiqim", "Valyuta", "To'lov turi", "Kategoriya", "Kontragent", "Izoh", "Kim yozdi"].map(H),
      ...rows.map((r) => [r.id, { d: r.op_date }, r.kind === "kirim" ? M(r.amount) : null, r.kind === "chiqim" ? M(r.amount) : null, r.currency, r.method || "", r.category || "", r.counterparty || "", r.note || "", r.user_name || ""])];
    const t = totals(rows), sum = [[{ v: `Jami — ${ym}`, s: 1 }], ["Valyuta", "Kirim", "Chiqim", "Farq"].map(H)];
    for (const [c, x] of Object.entries(t)) sum.push([c, M(x.kirim), M(x.chiqim), { v: r2(x.kirim - x.chiqim), s: 5 }]);
    sum.push(null, ["Kategoriya", "Summa", "Valyuta"].map(H));
    for (const [c, x] of Object.entries(t)) for (const [k, v] of Object.entries(x.cat).sort((p, q) => q[1] - p[1])) sum.push([k, M(v), c]);
    await upload("sendDocument", { chat_id: chatId, caption: `Kassa hisoboti ${ym}: ${rows.length} ta yozuv` },
      { field: "document", bytes: C.writeSheets([{ name: "Jami", rows: sum, widths: [34, 18, 18, 18] }, { name: "Yozuvlar", rows: list, widths: [7, 11, 16, 16, 8, 11, 20, 26, 40, 20], freeze: 2 }]),
        name: `Kassa_${ym}.xlsx`, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  async function cmdKochir(msg, arg) {
    const id = parseInt(String(arg || "").replace(/^#/, ""), 10);
    if (!id) return send(msg.chat.id, "Qaysi yozuv? Masalan: /kochir 12 (raqamlar: /kassa)");
    const gone = await db.ledgerDel(msg.chat.id, id);
    return send(msg.chat.id, gone.length ? "🗑 O'chirildi: " + line(gone[0]) : `#${id} topilmadi.`);
  }

  return { text, media, cmdKassa, cmdHisobot, cmdKochir, on: !!key };
}
