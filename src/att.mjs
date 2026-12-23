// Davomat (посещаемость): ishchi ofisdagi QR kodni skaner qiladi → Thermo Engineering_bot lokatsiya so'raydi →
// ofisdan uzoq bo'lmasa «keldi» / «ketdi» yoziladi (jadval attendance). Shu yerda — hisob: kun, kechikish, soat, oylik.
// Bir xil kod: dastur (src/App.jsx, «Боты → Посещаемость») va bot (api/_lib/bot.mjs, oy oxiri hisobot).
// Vaqt — Toshkent (UTC+5, yozgi vaqt yo'q).

export const ATT_MODE = "te_att";   // sozlamalar (rahbar): lines = { office, start, end, days, grace, code, people, pay, to, rep }
export const ATT_PEND = "te_attp";  // QR skaner qilindi, lokatsiya kutilmoqda (bot): lines = { tg, user_id, kind, exp }
export const ATT_TABLE = "attendance";
const TZ = 5 * 60;

export function attCfg(lines) {
  const L = (lines && typeof lines === "object" && !Array.isArray(lines) ? lines : {}) || {};
  const o = L.office && Number.isFinite(Number(L.office.lat)) && Number.isFinite(Number(L.office.lon)) && L.office.lat !== "" && L.office.lat != null
    ? { lat: Number(L.office.lat), lon: Number(L.office.lon), r: Math.max(30, Number(L.office.r) || 150) } : null;
  const hm = (s, d) => (/^\d{1,2}:\d{2}$/.test(String(s || "")) ? String(s).padStart(5, "0") : d);
  const rep = L.rep || {};
  return {
    office: o,
    start: hm(L.start, "09:00"), end: hm(L.end, "18:00"),
    days: Array.isArray(L.days) && L.days.length ? L.days.map(Number).filter((d) => d >= 0 && d <= 6) : [1, 2, 3, 4, 5, 6],
    grace: Math.max(0, Number(L.grace) >= 0 && L.grace !== "" && L.grace != null ? Number(L.grace) : 5),
    code: String(L.code || ""),
    people: Array.isArray(L.people) ? L.people.map(String) : [],
    pay: L.pay && typeof L.pay === "object" ? L.pay : {},
    to: Array.isArray(L.to) ? L.to.map(String) : [],
    rep: { on: rep.on !== false, time: hm(rep.time, "09:00") },
  };
}
export const attNewCode = () => {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const b = (globalThis.crypto && globalThis.crypto.getRandomValues) ? globalThis.crypto.getRandomValues(new Uint8Array(12)) : Array.from({ length: 12 }, () => Math.floor(Math.random() * 256));
  return Array.from(b, (x) => a[x % a.length]).join("");
};
// QR: bot uchun Mini App yoqilgan bo'lsa (BotFather → Configure Mini App) — skaner qilishi bilan sahifa ochiladi va lokatsiyani o'zi oladi;
// yoqilmagan bo'lsa — bot chatiga /start K<kod>, bot «📍 Belgilash» (shu sahifa) tugmasini beradi
export const ATT_APP_URL = "https://thermo-ai-os.vercel.app/davomat/";
export const attLink = (bot, code, app = false) => "https://t.me/" + String(bot || "").replace(/^@/, "") + (app ? "?startapp=K" + code + "&mode=compact" : "?start=K" + code);
// Telegram Mini App initData tekshiruvi (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
// hmac(key, text) → hex; kalit: HMAC_SHA256("WebAppData", token)
export function attInitCheck(init, token, hmac, maxAgeSec = 3600, nowSec = Math.floor(Date.now() / 1000)) {
  const q = new URLSearchParams(String(init || ""));
  const hash = q.get("hash"); if (!hash || !token) return null;
  q.delete("hash");
  const dcs = [...q.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => k + "=" + v).join("\n");
  if (hmac(hmac("WebAppData", token, true), dcs) !== hash) return null;
  const auth = Number(q.get("auth_date")) || 0;
  if (!auth || nowSec - auth > maxAgeSec) return null;
  let user = null; try { user = JSON.parse(q.get("user") || "null"); } catch (e) { user = null; }
  if (!user || !user.id) return null;
  return { user, start: q.get("start_param") || "" };
}

// masofa, metr
export function distM(lat1, lon1, lat2, lon2) {
  const R = 6371000, r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
}
const tk = (iso) => new Date(Date.parse(iso) + TZ * 60000);
export const tkDay = (iso) => tk(iso).toISOString().slice(0, 10);
export const tkMin = (iso) => { const d = tk(iso); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
export const hmOf = (m) => (m == null ? "" : String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"));
export const minOf = (hm) => { const [h, m] = String(hm).split(":").map(Number); return h * 60 + (m || 0); };
export const durTxt = (m) => { m = Math.max(0, Math.round(m || 0)); const h = Math.floor(m / 60), r = m % 60; return h ? h + " soat" + (r ? " " + r + " daq" : "") : r + " daq"; };
export const durRu = (m) => { m = Math.max(0, Math.round(m || 0)); const h = Math.floor(m / 60), r = m % 60; return h ? h + " ч" + (r ? " " + r + " мин" : "") : r + " мин"; };
export const dowOf = (day) => new Date(day + "T12:00:00Z").getUTCDay();
export function monthDays(ym) {
  const [y, m] = ym.split("-").map(Number), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => ym + "-" + String(i + 1).padStart(2, "0"));
}
export const prevMonth = (ym) => { const [y, m] = ym.split("-").map(Number); return m === 1 ? y - 1 + "-12" : y + "-" + String(m - 1).padStart(2, "0"); };

// bir kun (bir xodim): birinchi «keldi», oxirgi «ketdi»; hisobga faqat ok !== false yozuvlar
export function attDay(cfg, recs) {
  const ok = recs.filter((r) => r.ok !== false).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const ins = ok.filter((r) => r.kind === "in"), outs = ok.filter((r) => r.kind === "out");
  const i0 = ins[0] || null, o1 = outs.length ? outs[outs.length - 1] : null;
  const inM = i0 ? tkMin(i0.at) : null, outM = o1 && (!i0 || o1.at > i0.at) ? tkMin(o1.at) : null;
  const S = minOf(cfg.start), E = minOf(cfg.end);
  const late = inM != null && inM > S + cfg.grace ? inM - S : 0;
  const early = outM != null && outM < E ? E - outM : 0;
  const work = inM != null && outM != null ? Math.max(0, outM - inM) : 0;
  const inSched = inM != null && outM != null ? Math.max(0, Math.min(outM, E) - Math.max(inM, S)) : 0;
  const warn = ok.some((r) => r.acc == null && r.src !== "manual"); // lokatsiya aniqligi yo'q (xaritadan qo'lda tanlangan bo'lishi mumkin)
  return { inM, outM, late, early, work, inSched, open: inM != null && outM == null, warn, manual: ok.some((r) => r.src === "manual"), rejected: recs.filter((r) => r.ok === false).length, recs: ok };
}

// oy hisobi: people — [{ id, name }]; today — 'YYYY-MM-DD' (joriy oy uchun kelajak kunlari hisobga olinmaydi)
export function attMonth(cfg, records, people, ym, today) {
  const days = monthDays(ym);
  const work = days.filter((d) => cfg.days.includes(dowOf(d)));
  const past = work.filter((d) => !today || d <= today);
  const S = minOf(cfg.start), E = minOf(cfg.end), plan = Math.max(1, E - S); // bir kunlik reja, daqiqa
  const byUser = new Map();
  records.forEach((r) => { if (!r.day || String(r.day).slice(0, 7) !== ym) return; const k = String(r.user_id); if (!byUser.has(k)) byUser.set(k, new Map()); const m = byUser.get(k); const d = String(r.day).slice(0, 10); if (!m.has(d)) m.set(d, []); m.get(d).push(r); });
  const rows = people.map((p) => {
    const m = byUser.get(String(p.id)) || new Map();
    const list = days.map((d) => ({ day: d, workday: cfg.days.includes(dowOf(d)), ...attDay(cfg, m.get(d) || []) }));
    const pres = list.filter((x) => x.inM != null);
    const absent = past.filter((d) => !m.has(d) || attDay(cfg, m.get(d)).inM == null);
    const lates = pres.filter((x) => x.late > 0), earlies = pres.filter((x) => x.early > 0);
    const hours = pres.reduce((a, x) => a + x.work, 0), sched = pres.reduce((a, x) => a + x.inSched, 0);
    const salary = Number(cfg.pay[String(p.id)]) || 0;
    const due = salary ? Math.min(salary, Math.round((salary * sched) / (work.length * plan) / 1000) * 1000) : 0;
    return { id: String(p.id), name: p.name, days: list, present: pres.length, absent: absent.length, absentDays: absent,
      lateN: lates.length, lateMin: lates.reduce((a, x) => a + x.late, 0), earlyN: earlies.length, earlyMin: earlies.reduce((a, x) => a + x.early, 0),
      open: pres.filter((x) => x.open).length, hours, sched, salary, due };
  });
  return { ym, workDays: work.length, pastDays: past.length, planMin: plan, rows };
}

const fmtN = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
export const attSum = fmtN;
// Excel (один лист, по-русски): сначала итоги, потом по дням
export function attTable(rep, cfg) {
  const h = (m) => Math.round((m / 60) * 10) / 10;
  const T = [["Посещаемость · " + rep.ym + " · график " + cfg.start + "–" + cfg.end + " · рабочих дней: " + rep.workDays], [],
    ["Сотрудник", "Дней пришёл", "Пропуски", "Опоздания (раз)", "Опоздания (мин)", "Ранний уход (раз)", "Ранний уход (мин)", "Отработано (ч)", "В рабочее время (ч)", "Оклад", "К выплате"]];
  rep.rows.forEach((r) => T.push([r.name, r.present, r.absent, r.lateN, r.lateMin, r.earlyN, r.earlyMin, h(r.hours), h(r.sched), r.salary || "", r.salary ? r.due : ""]));
  T.push([], ["По дням"], ["Сотрудник", "Дата", "Пришёл", "Ушёл", "Отработано (ч)", "Опоздание (мин)", "Ранний уход (мин)", "Примечание"]);
  rep.rows.forEach((r) => r.days.forEach((d) => {
    if (d.inM == null && !(d.workday && r.absentDays.includes(d.day))) return;
    const note = [d.inM == null ? "не пришёл" : "", d.open ? "уход не отмечен" : "", d.manual ? "вручную" : "", d.warn ? "нет точности локации" : ""].filter(Boolean).join(", ");
    T.push([r.name, d.day.split("-").reverse().join("."), hmOf(d.inM), hmOf(d.outM), d.work ? h(d.work) : "", d.late || "", d.early || "", note]);
  }));
  return T;
}
// короткий текст для Telegram (по-русски)
export function attText(rep, esc = (s) => s) {
  const L = ["🕘 <b>Посещаемость · " + rep.ym + "</b> (рабочих дней: " + rep.pastDays + (rep.pastDays !== rep.workDays ? " из " + rep.workDays : "") + ")", ""];
  if (!rep.rows.length) L.push("Сотрудников нет.");
  rep.rows.forEach((r) => {
    L.push("👤 <b>" + esc(r.name) + "</b> — дней: " + r.present + (r.absent ? ", пропусков: " + r.absent : "") + " · " + durRu(r.hours));
    const x = [r.lateN ? "опоздания: " + r.lateN + " (" + durRu(r.lateMin) + ")" : "", r.earlyN ? "ранний уход: " + r.earlyN : "", r.open ? "уход не отмечен: " + r.open : ""].filter(Boolean);
    if (x.length) L.push("   ⚠️ " + x.join(", "));
    if (r.salary) L.push("   💰 " + fmtN(r.due) + " из " + fmtN(r.salary) + " сум");
  });
  return L.join("\n");
}
