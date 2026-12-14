// Sentry для Telegram-ботов (функции Supabase tg, smeta, zakaz, ostatka, bots) — без SDK, обычный fetch.
// Подключается ПЕРВОЙ строкой в index.ts функции, до кода бота (бот закреплён на своём коммите и не меняется):
//   import "https://cdn.jsdelivr.net/gh/Akbar-Thermo/thermo-ai-os@<коммит>/supabase/functions/_shared/sentry.js?fn=tg";
// Что ловит: ошибки обработчика запроса (Deno.serve), ответы 5xx, console.error (боты пишут туда свои ошибки),
// необработанные ошибки и промисы. Отправляет в Sentry, проект thermo-bots (организация thermo-engineeringuz).
// Токены ботов, ключи и пароли из текста вырезаются. Не больше 30 событий в минуту, одинаковые — раз в 5 минут.
const DSN = "https://c1349d7ed17698e19164af292354632e@o4512599039213568.ingest.us.sentry.io/4512599094525952";
const m = DSN.match(/^https:\/\/([^@]+)@([^/]+)\/(\d+)$/);
const KEY = m[1], HOST = m[2], PROJECT = m[3];
const ENDPOINT = `https://${HOST}/api/${PROJECT}/envelope/?sentry_version=7&sentry_key=${KEY}&sentry_client=thermo-edge%2F1.0`;
const FN = (() => { try { return new URL(import.meta.url).searchParams.get("fn") || "bot"; } catch (e) { return "bot"; } })();

const scrub = (s) => String(s == null ? "" : s)
  .replace(/bot\d{6,}:[\w-]{20,}/g, "bot<token>")
  .replace(/\b\d{8,}:[A-Za-z0-9_-]{30,}\b/g, "<token>")
  .replace(/\b(sk-ant-[\w-]+|sk_[\w]{20,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/g, "<key>")
  .replace(/(password|parol|pass|secret|token|apikey|api_key)(["'\s:=]+)[^\s"',}]+/gi, "$1$2<hidden>")
  .slice(0, 4000);

const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

function frames(stack) {
  const out = [];
  for (const line of String(stack || "").split("\n").slice(1, 40)) {
    const x = line.match(/at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/);
    if (!x) continue;
    const file = x[2].replace(/^https:\/\/cdn\.jsdelivr\.net\/gh\/Akbar-Thermo\/thermo-ai-os@([0-9a-f]{7})[0-9a-f]*\//, "$1/");
    out.push({ function: x[1] || "?", filename: file, lineno: +x[3], colno: +x[4], in_app: !/node_modules|deno\.land|jsr:|npm:|ext:/.test(file) });
  }
  return out.reverse(); // Sentry: сначала самый ранний кадр
}

let windowStart = Date.now(), sentInWindow = 0;
const recent = new Map();
const pending = new Set();
let sending = false; // не ловить свои же ошибки отправки

function send(event) {
  const now = Date.now();
  if (now - windowStart > 60e3) { windowStart = now; sentInWindow = 0; }
  if (sentInWindow >= 30) return;
  const fp = event._fp; delete event._fp;
  if (fp) { const t = recent.get(fp); if (t && now - t < 300e3) return; recent.set(fp, now); if (recent.size > 200) recent.clear(); }
  sentInWindow++;
  const id = hex(16);
  const body = JSON.stringify({ event_id: id, sent_at: new Date().toISOString() }) + "\n" + JSON.stringify({ type: "event" }) + "\n" +
    JSON.stringify({ event_id: id, timestamp: now / 1000, platform: "javascript", environment: "production", server_name: FN, logger: FN,
      tags: { function: FN, runtime: "supabase-edge" }, ...event });
  const p = (async () => { sending = true; try { await fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/x-sentry-envelope" }, body }); } catch (e) {} finally { sending = false; } })();
  pending.add(p); p.finally(() => pending.delete(p));
  try { globalThis.EdgeRuntime && globalThis.EdgeRuntime.waitUntil && globalThis.EdgeRuntime.waitUntil(p); } catch (e) {}
}

export function captureException(err, extra) {
  if (sending) return;
  const e = err instanceof Error ? err : new Error(scrub(typeof err === "string" ? err : JSON.stringify(err)));
  const msg = scrub(e.message);
  send({ level: "error", _fp: (e.name || "Error") + ":" + msg.slice(0, 120),
    exception: { values: [{ type: e.name || "Error", value: msg, stacktrace: { frames: frames(e.stack) } }] },
    extra: extra ? JSON.parse(scrub(JSON.stringify(extra))) : undefined });
}
export function captureMessage(text, level = "error", extra) {
  if (sending) return;
  const msg = scrub(text);
  send({ level, _fp: level + ":" + msg.slice(0, 120), message: { formatted: msg }, extra });
}
globalThis.TE_SENTRY = { captureException, captureMessage };

// console.error → Sentry (боты ловят свои ошибки и пишут их сюда); в логах Supabase всё остаётся как было
const origError = console.error.bind(console);
console.error = (...args) => {
  origError(...args);
  try {
    if (sending) return;
    const err = args.find((a) => a instanceof Error);
    const text = args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch (e) { return String(a); } })())).join(" ");
    if (err) captureException(err, { console: scrub(text).slice(0, 1000) });
    else captureMessage(text, "error");
  } catch (e) {}
};

// ошибки вне обработчика
try {
  globalThis.addEventListener("error", (ev) => { try { captureException(ev.error || ev.message); } catch (e) {} });
  globalThis.addEventListener("unhandledrejection", (ev) => { try { captureException(ev.reason); } catch (e) {} });
} catch (e) {}

// обработчик запросов бота: падение и ответ 5xx → Sentry (сам ответ не меняется)
const origServe = Deno.serve.bind(Deno);
Deno.serve = (...args) => {
  const i = args.findIndex((a) => typeof a === "function");
  if (i >= 0) {
    const h = args[i];
    args[i] = async (req, info) => {
      try {
        const res = await h(req, info);
        if (res && res.status >= 500) captureMessage(`${FN}: ответ ${res.status} на ${new URL(req.url).pathname}`, "error");
        return res;
      } catch (e) {
        captureException(e, { path: (() => { try { return new URL(req.url).pathname; } catch (x) { return ""; } })() });
        throw e;
      }
    };
  } else if (args[0] && typeof args[0].handler === "function") {
    const h = args[0].handler;
    args[0] = { ...args[0], handler: async (req, info) => { try { return await h(req, info); } catch (e) { captureException(e); throw e; } } };
  }
  return origServe(...args);
};
