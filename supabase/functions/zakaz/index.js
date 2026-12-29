// Thermo — ЕДИНЫЙ Telegram-бот (функция Supabase «zakaz», бот @thermo_postavka_bot), код api/_lib в режиме unified (19.12.2026):
// • группы поставщиков — как раньше: накладная → «Объект выбирает» → группа расходов; ответ поставщика на заказ → группа расходов;
// • группа расходов и другие разрешённые группы — касса (/taksi 50 000 …);
// • личный чат — вопросы, ИИ, смета (список мастера, пересланный боту), «📤 Postavshiklarga zakaz» → группы поставщиков + лист доставщику.
// Старые боты «tg» (@thermokassa_bot) и «smeta» отвечают только «бот переехал» и дорабатывают старые кнопки.
// Секреты функций (руководитель ставит сам): ZAKAZ_BOT_TOKEN — токен бота от @BotFather. ИИ — только Claude Haiku 5.5.
// Excel (прайсы в .xlsx): index.ts кладёт библиотеку в globalThis.TE_XLSX. Подключение: один раз ?setup=1.
import { createHash, createHmac } from "node:crypto";
import { attInitCheck } from "../../../src/att.mjs";
import { ordSheetPng } from "../../../src/ordsheet.mjs";
import { pdfPng } from "../../../src/pdfimg.mjs";
import { makeRest } from "../tg/_lib/rest.mjs";
import { makeBot } from "../tg/_lib/bot.mjs";
import { makeAI } from "../tg/_lib/ai.mjs";
import { makeVoice } from "../tg/_lib/voice.mjs";

const env = (k) => (Deno.env.get(k) || "").trim();
const TOKEN = env("ZAKAZ_BOT_TOKEN").replace(/\s+/g, "").replace(/^["'`]+|["'`]+$/g, "").replace(/^bot(?=\d)/i, "");
const SECRET = TOKEN ? createHash("sha256").update("thermo-zakaz:" + TOKEN).digest("hex").slice(0, 48) : "";
const URL_ = env("TG_DB_URL") || env("SUPABASE_URL");
const ANON = env("TG_DB_KEY") || env("SUPABASE_ANON_KEY");
const LOGIN = env("TG_BOT_LOGIN"), PASS = Deno.env.get("TG_BOT_PASSWORD") || "";
const AI = makeAI({ key: env("ANTHROPIC_API_KEY"), model: "claude-haiku-5-5" }); // только Haiku 5.5
const VOICE = makeVoice({ azureKey: env("AZURE_SPEECH_KEY"), azureRegion: env("AZURE_SPEECH_REGION"), groqKey: env("GROQ_API_KEY"), elevenKey: env("ELEVENLABS_API_KEY"), elevenModel: env("ELEVENLABS_MODEL"), elevenVoiceF: env("ELEVENLABS_VOICE_F"), elevenVoiceM: env("ELEVENLABS_VOICE_M") });

async function tg(method, payload) {
  const r = await fetch("https://api.telegram.org/bot" + TOKEN + "/" + method, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok && !/message is not modified/.test(j.description || "")) throw new Error(method + ": " + (j.description || r.status));
  return j.result;
}
async function upload(method, params, file) {
  const fd = new FormData();
  Object.entries(params || {}).forEach(([k, v]) => fd.append(k, String(v)));
  fd.append(file.field || "document", new Blob([file.bytes], { type: file.mime || "application/octet-stream" }), file.name || "file");
  const r = await fetch("https://api.telegram.org/bot" + TOKEN + "/" + method, { method: "POST", body: fd });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(method + ": " + (j.description || r.status));
  return j.result;
}
async function download(fileId) {
  const f = await tg("getFile", { file_id: fileId });
  if (!f || !f.file_path) throw new Error("getFile: нет файла");
  let r;
  try { r = await fetch("https://api.telegram.org/file/bot" + TOKEN + "/" + f.file_path); } catch (e) { throw new Error("download: нет связи"); }
  if (!r.ok) throw new Error("download " + r.status);
  return { bytes: new Uint8Array(await r.arrayBuffer()), path: f.file_path };
}
let bot = null;
// Excel → строки всех листов (библиотека из index.ts; нет — Excel не читается)
function sheet(bytes) {
  const X = globalThis.TE_XLSX;
  if (!X || !X.read) return null;
  const wb = X.read(bytes, { type: "array" });
  return wb.SheetNames.map((n) => X.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "" }));
}
const getBot = () => bot || (bot = makeBot({ db: makeRest({ url: URL_, anon: ANON, login: LOGIN, password: PASS }), tg, upload, ai: AI, file: download, voice: VOICE, memKey: TOKEN, sheet, pdfPng, unified: true }));
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Davomat Mini App (public/davomat): ?att=info — Mini App yoqilganmi; POST ?att=1 { init, code, lat, lon, acc } — keldi/ketdi
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
const cjson = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS } });
const hmac = (key, text, raw) => { const h = createHmac("sha256", key).update(text); return raw ? h.digest() : h.digest("hex"); };
let appInfo = null;
async function attRoute(req, kind) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!TOKEN) return cjson(200, { ok: false, text: "Бот не настроен" });
  if (kind === "info") {
    if (!appInfo || Date.now() - appInfo.t > 5 * 60000) { try { const me = await tg("getMe", {}); appInfo = { t: Date.now(), bot: me.username, app: !!me.has_main_web_app }; } catch (e) { return cjson(200, { ok: false }); } }
    return cjson(200, { ok: true, bot: appInfo.bot, app: appInfo.app });
  }
  if (req.method !== "POST") return cjson(405, { ok: false });
  let b = null; try { b = await req.json(); } catch (e) { b = null; }
  if (!b) return cjson(400, { ok: false, text: "Неверный запрос" });
  const v = attInitCheck(b.init, TOKEN, hmac);
  if (!v) return cjson(200, { ok: false, text: "Не прошла проверка Telegram. Откройте страницу заново в Telegram." });
  const code = String((/^K([A-Za-z0-9]{6,32})$/.exec(v.start) || [])[1] || b.code || "").slice(0, 32);
  try {
    return cjson(200, await getBot().attWeb({ tgId: v.user.id, code, lat: Number(b.lat), lon: Number(b.lon), acc: b.acc == null || b.acc === "" ? null : Number(b.acc) }));
  } catch (e) { console.error("zakaz att:", e && e.message); return cjson(200, { ok: false, text: "Ошибка: " + String((e && e.message) || e).slice(0, 120) }); }
}

Deno.serve(async (req) => {
  // проверка картинки заказа (образец, без данных базы): ?sheet=test → PNG
  if (new URL(req.url).searchParams.get("sheet") === "test") {
    const png = await ordSheetPng({ title: "ЛИСТ ДОСТАВКИ: Образец · поставка №1", info: ["Адрес: —", "Клиент: —", "Мастер: —"], section: "ПОСТАВКА №1", supplier: "Поставщик", rows: [{ name: "Отвод 25 MM", brand: "Pilsa", qty: 40, unit: "шт" }] });
    return png ? new Response(png, { headers: { "Content-Type": "image/png", ...CORS } }) : cjson(500, { ok: false, error: "картинка не нарисована (см. логи)" });
  }
  // «📤 Заказ поставщикам» из программы: программа пишет строку zk_order_req (сессия), потом будит бота — ответ: что отправлено
  if (new URL(req.url).searchParams.get("ordq") === "1") {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (!TOKEN) return cjson(200, { ok: false, results: [] });
    try { return cjson(200, { ok: true, ...(await getBot().handle({ te_ordq: true })) }); }
    catch (e) { console.error("zakaz ordq:", e && e.message); return cjson(200, { ok: false, error: String((e && e.message) || e).slice(0, 200), results: [] }); }
  }
  const att = new URL(req.url).searchParams.get("att");
  if (att) return attRoute(req, att);
  // старые вкладки программы ещё могут «будить» бота (?poke=1) — больше ничего не делает
  if (new URL(req.url).searchParams.get("poke") === "1") return new Response("ok", { status: 200, headers: { "Access-Control-Allow-Origin": "*" } });
  if (req.method !== "POST") {
    const st = { ok: true, unified: true, bot: !!TOKEN, db: !!(URL_ && ANON), account: !!(LOGIN && PASS), model: AI ? AI.model : false, voice: !!VOICE, excel: !!(globalThis.TE_XLSX && globalThis.TE_XLSX.read) };
    // ?setup=1 — подключить вебхук этого бота к этой функции (токен не показывается)
    if (TOKEN && new URL(req.url).searchParams.get("setup") === "1") {
      const base = env("SUPABASE_URL");
      try {
        await tg("setWebhook", { url: base + "/functions/v1/zakaz", secret_token: SECRET, allowed_updates: ["message", "callback_query", "my_chat_member"], drop_pending_updates: true });
        const me = await tg("getMe", {});
        return json(200, { ...st, webhook: "ok", username: me && me.username });
      } catch (e) { return json(200, { ...st, webhook: "error: " + String(e.message || e).slice(0, 200) }); }
    }
    // ?recaption=1 — подписи уже отправленных в группу расходов накладных — заново, по текущему виду (только правка своих сообщений)
    if (TOKEN && new URL(req.url).searchParams.get("recaption") === "1") {
      try { return json(200, { ok: true, recaption: await getBot().handle({ te_recaption: true }) }); }
      catch (e) { return json(200, { ok: false, error: String(e.message || e).slice(0, 200) }); }
    }
    // ?rezk=1 — ждущие накладные: заново угадать объект (товары + текст + ИИ) и обновить сообщения у выбирающих
    if (TOKEN && new URL(req.url).searchParams.get("rezk") === "1") {
      try { return json(200, { ok: true, rezk: await getBot().handle({ te_rezk: true }) }); }
      catch (e) { return json(200, { ok: false, error: String(e.message || e).slice(0, 200) }); }
    }
    return json(200, st);
  }
  if (!TOKEN || req.headers.get("x-telegram-bot-api-secret-token") !== SECRET) return json(401, { ok: false });
  let upd = null;
  try { upd = await req.json(); } catch (e) { upd = null; }
  // «Да, это я» / «Нет» для входа по лицу с нового устройства — решает функция face
  if (upd && upd.callback_query && /^fa:/.test(String(upd.callback_query.data || ""))) {
    let text = "Не получилось, попробуйте ещё раз";
    try {
      const r = await fetch(env("SUPABASE_URL") + "/functions/v1/face", { method: "POST", headers: { "Content-Type": "application/json", "x-te-bot": SECRET }, body: JSON.stringify({ cq: upd.callback_query }) });
      const j = await r.json(); if (j && j.text) text = j.text;
    } catch (e) { console.error("zakaz face:", e && e.message); }
    try { await tg("answerCallbackQuery", { callback_query_id: upd.callback_query.id, text }); } catch (e) {}
    return json(200, { ok: true });
  }
  if (upd) {
    try { await getBot().handle(upd); }
    catch (e) {
      console.error("zakaz:", e && e.message);
      const chat = (upd.message && upd.message.chat) || (upd.callback_query && upd.callback_query.message && upd.callback_query.message.chat);
      if (chat && chat.type === "private") { try { await tg("sendMessage", { chat_id: chat.id, text: "⚠️ Ошибка: " + String((e && e.message) || e).replace(/^\w+: /, "").slice(0, 200) }); } catch (e2) {} }
    }
  }
  return json(200, { ok: true });
});
