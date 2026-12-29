// Бэкап базы Thermo — на сервере (30.12.2026, просьба руководителя: все бэкапы — только в его Telegram и в Supabase).
// Каждую ночь в 00:00 (pg_cron, supabase/secure/14_backup.sql) и по кнопке: вся база → .json.gz → закрытое хранилище «backups» (60 дней) + один Telegram.
// Получатель и секрет расписания — таблица te_bak_cfg, закрыта для сайта. Паролей в файле нет.
const env = (k: string) => (Deno.env.get(k) || "").trim();
const URL_ = env("SUPABASE_URL"), KEY = env("SUPABASE_SERVICE_ROLE_KEY"), BUCKET = "backups", KEEP_DAYS = 60;
const TOKEN = env("ZAKAZ_BOT_TOKEN").replace(/\s+/g, "").replace(/^["'`]+|["'`]+$/g, "").replace(/^bot(?=\d)/i, "");
const ORIGINS = ["https://thermo-ai-os.vercel.app"];
const AUTH = { apikey: KEY, authorization: "Bearer " + KEY };
// первые 10 — то, что восстанавливает программа (RESTORE_ORDER); остальные — на всякий случай
const TABLES = ["products", "suppliers", "objects", "finance_ops", "requests", "masters", "warehouse", "wh_moves", "users", "audit_log", "usta_lists", "attendance", "bux_ledger", "zk_order_req"];
const PAGE = 1000, enc = new TextEncoder();
const NAME = /^thermo_(?:backup_\d{4}-\d{2}-\d{2}(?:_\d{2}-\d{2}-\d{2})?\.json\.gz|arxiv_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.xlsx)$/;

async function rest(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const r = await fetch(URL_ + "/rest/v1/" + path, { ...init, headers: { ...AUTH, "content-type": "application/json", ...(init.headers || {}) } });
  if (!r.ok) throw new Error("база: " + r.status + " " + (await r.text()).slice(0, 150));
  return r;
}
const rows = async (path: string) => await (await rest(path)).json();
const cfg = async () => { const c = (await rows("te_bak_cfg?select=*&limit=1"))[0]; if (!c) throw new Error("нет настройки te_bak_cfg"); return c; };

// Ташкент — UTC+5 круглый год
const tash = (d = new Date()) => new Date(d.getTime() + 5 * 3600e3).toISOString();
const stamp = () => tash().slice(0, 19).replace("T", "_").replace(/:/g, "-");
const ru = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");

// таблица → поток: страницы ответа базы идут в архив как есть, без разбора (мало процессора и памяти)
async function putTable(t: string, w: WritableStreamDefaultWriter<Uint8Array>) {
  const page = async (from: number, count = false) => {
    const r = await rest(t + "?select=*&order=created_at.asc,id.asc&offset=" + from + "&limit=" + PAGE, count ? { headers: { prefer: "count=exact" } } : {});
    const m = /^(?:(\d+)-(\d+)|\*)\/(\d+|\*)$/.exec(r.headers.get("content-range") || "");
    return { b: new Uint8Array(await r.arrayBuffer()), n: m && m[1] ? Number(m[2]) - Number(m[1]) + 1 : 0, total: m && m[3] !== "*" ? Number(m[3]) : 0 };
  };
  let n = 0;
  const put = async (p: { b: Uint8Array; n: number }) => {
    if (!p.n) return;
    if (p.b[0] !== 91 || p.b[p.b.length - 1] !== 93) throw new Error(t + ": непонятный ответ базы");
    if (n) await w.write(enc.encode(","));
    await w.write(p.b.subarray(1, p.b.length - 1)); n += p.n;
  };
  const first = await page(0, true);
  await put(first);
  for (let from = PAGE; from < first.total; from += PAGE * 5) {
    const part = await Promise.all([0, 1, 2, 3, 4].map((i) => from + i * PAGE).filter((x) => x < first.total).map((x) => page(x)));
    for (const p of part) await put(p);
  }
  if (n < first.total) throw new Error(t + ": прочитано " + n + " из " + first.total);
  return n;
}
async function dump(note: string) {
  const gz = new CompressionStream("gzip"), w = gz.writable.getWriter(), out = new Response(gz.readable).arrayBuffer(), count: Record<string, number> = {};
  out.catch(() => {});
  try {
    await w.write(enc.encode('{"_app":"ThermoAI","_date":' + JSON.stringify(new Date().toISOString()) + ',"_note":' + JSON.stringify(note) + ',"tables":{'));
    for (let i = 0; i < TABLES.length; i++) {
      await w.write(enc.encode((i ? "," : "") + JSON.stringify(TABLES[i]) + ":["));
      count[TABLES[i]] = await putTable(TABLES[i], w);
      await w.write(enc.encode("]"));
    }
    await w.write(enc.encode("}}")); await w.close();
  } catch (e) { w.abort(e).catch(() => {}); throw e; }
  if (!count.products && !count.objects) throw new Error("база вернулась пустой");
  return { bytes: new Uint8Array(await out), count };
}

// хранилище
const sto = async (method: string, path: string, body?: BodyInit, type?: string) => {
  const r = await fetch(URL_ + "/storage/v1/" + path, { method, headers: { ...AUTH, ...(type ? { "content-type": type } : {}), ...(method === "POST" && path.startsWith("object/" + BUCKET) ? { "x-upsert": "true" } : {}) }, body });
  if (!r.ok) throw new Error("хранилище: " + r.status + " " + (await r.text()).slice(0, 150));
  return r;
};
const save = (name: string, bytes: Uint8Array, type: string) => sto("POST", "object/" + BUCKET + "/" + name, bytes, type);
const list = async () => (await (await sto("POST", "object/list/" + BUCKET, JSON.stringify({ prefix: "", limit: 1000, sortBy: { column: "created_at", order: "desc" } }), "application/json")).json())
  .filter((x: any) => NAME.test(x.name)).map((x: any) => ({ name: x.name, size: (x.metadata && x.metadata.size) || 0, at: x.created_at }));
async function prune() {
  const cut = tash(new Date(Date.now() - KEEP_DAYS * 864e5)).slice(0, 10);
  const old = (await list()).map((x: any) => x.name).filter((n: string) => (/\d{4}-\d{2}-\d{2}/.exec(n) || ["9"])[0] < cut);
  if (old.length) await sto("DELETE", "object/" + BUCKET, JSON.stringify({ prefixes: old }), "application/json");
}

// Telegram — только один получатель
async function tg(method: string, chat: string, fields: Record<string, string>, file?: { name: string; bytes: Uint8Array }) {
  const fd = new FormData();
  Object.entries({ chat_id: chat, disable_notification: "true", ...fields }).forEach(([k, v]) => fd.append(k, v));
  if (file) fd.append("document", new Blob([file.bytes]), file.name);
  const r = await fetch("https://api.telegram.org/bot" + TOKEN + "/" + method, { method: "POST", body: fd });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error("Telegram: " + (j.description || r.status));
}
// файл уже в хранилище; Telegram не принял — бэкап всё равно есть, говорим об этом
async function send(chat: string, name: string, bytes: Uint8Array, caption: string) {
  try {
    if (bytes.length > 49e6) { await tg("sendMessage", chat, { text: caption + "\n⚠️ Файл больше 50 МБ — Telegram не принимает. Лежит в Supabase: " + name }); return "больше 50 МБ"; }
    await tg("sendDocument", chat, { caption }, { name, bytes }); return "";
  } catch (e) { console.error("backup tg", String(e)); return String((e as Error).message || e); }
}
const audit = (who: any, action: string, detail: string) => rest("audit_log", { method: "POST", body: JSON.stringify({ action, entity: "backup", detail, user_name: who ? who.name || who.username : "Сервер", role: who ? who.role : "server", ts: new Date().toISOString() }) }).catch((e) => console.error("backup log", String(e)));
const mb = (n: number) => (n / 1048576).toFixed(1).replace(".", ",") + " МБ";

async function run(note: string, who: any, night: boolean) {
  const c = await cfg(), now = tash();
  const day = night ? tash(new Date(Date.now() - 12 * 3600e3)).slice(0, 10) : now.slice(0, 10); // ночью — за день, который закончился
  const name = "thermo_backup_" + (night ? day : stamp()) + ".json.gz";
  if (night && c.last && c.last.name === name && c.last.tg) return { ok: true, skip: true, name };
  const { bytes, count } = await dump(note);
  await save(name, bytes, "application/gzip");
  const all = Object.values(count).reduce((a, x) => a + x, 0);
  const err = await send(c.chat, name, bytes, "💾 Thermo — бэкап" + (night ? " на конец дня " + ru(day) : " " + ru(now) + " " + now.slice(11, 16) + " · " + note + (who ? " · " + (who.name || who.username) : "")) +
    "\nОбъектов: " + count.objects + " · операций: " + count.finance_ops + " · товаров: " + count.products);
  await rest("te_bak_cfg?id=eq.1", { method: "PATCH", body: JSON.stringify({ last: { name, at: new Date().toISOString(), size: bytes.length, tg: !err, err, count } }) });
  await audit(who, night ? "Автобэкап" : "Бэкап", name + " · записей: " + all + " · " + mb(bytes.length) + " · Supabase" + (err ? " · в Telegram не ушёл: " + err : " + Telegram") + (night ? "" : " · " + note));
  if (night) await prune().catch((e) => console.error("backup prune", String(e)));
  return { ok: true, name, size: bytes.length, rows: all, tg: !err, err };
}

// кто просит: сессия программы; full — руководитель или «как руководитель», bak — право «Бэкап»
async function session(tok: string) {
  if (!/^[\w-]{16,128}$/.test(tok)) return null;
  const s = (await rows("te_sessions?select=user_id&token=eq." + encodeURIComponent(tok) + "&expires_at=gt." + encodeURIComponent(new Date().toISOString()) + "&limit=1"))[0];
  const u = s && (await rows("users?select=id,name,username,role,status&id=eq." + s.user_id + "&limit=1"))[0];
  if (!u || u.status !== "active" || u.role === "staff") return null;
  const r = (await rows("requests?select=lines&mode=eq.te_perms&limit=1"))[0], p = (r && r.lines && r.lines[u.id] && r.lines[u.id].perms) || {}, on = (x: unknown) => x === true || x === "true";
  const full = u.role === "boss" || on(p.boss);
  return { ...u, full, bak: full || on(p.backup) };
}
const later = (p: Promise<unknown>) => { const q = p.catch((e) => console.error("backup", String(e))); try { (globalThis as any).EdgeRuntime.waitUntil(q); } catch (_) { /* просто идёт сама */ } };

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") || "";
  const H = { "access-control-allow-origin": ORIGINS.includes(origin) ? origin : ORIGINS[0], "access-control-allow-headers": "content-type, x-te-session", "access-control-allow-methods": "POST, OPTIONS", "access-control-max-age": "86400", vary: "origin", "cache-control": "no-store" };
  const out = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...H, "content-type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: H });
  if (req.method !== "POST") return out({ error: "bad" }, 405);
  const act = new URL(req.url).searchParams.get("act") || "";
  try {
    const sec = req.headers.get("x-te-bak") || "";
    if (sec) { // расписание базы
      if ((await cfg()).secret !== sec) return out({ error: "forbidden" }, 403);
      if (act === "check") { // файл открывается и в нём всё, что должно быть (наружу — только количества)
        const name = (await list()).filter((x: any) => /\.gz$/.test(x.name))[0].name;
        const d = await new Response((await sto("GET", "object/" + BUCKET + "/" + name)).body!.pipeThrough(new DecompressionStream("gzip"))).json();
        return out({ name, app: d._app, count: Object.fromEntries(Object.entries(d.tables).map(([k, v]) => [k, (v as any[]).length])), pass: d.tables.users.filter((u: any) => u.pass_hash).length });
      }
      const job = run("ночной бэкап", null, true).catch(async (e) => {
        const why = String((e && e.message) || e); console.error("backup", why);
        await audit(null, "Автобэкап не удался", why);
        try { await tg("sendMessage", (await cfg()).chat, { text: "⚠️ Ночной бэкап Thermo не удался: " + why + "\nЧерез 20 минут сервер попробует ещё раз." }); } catch (_) { /* уже в журнале */ }
      });
      later(job); return out({ ok: true });
    }
    if (!ORIGINS.includes(origin)) return out({ error: "forbidden" }, 403);
    const me = await session(req.headers.get("x-te-session") || "");
    if (!me) return out({ error: "Сессия закончилась — войдите заново" }, 200);
    if (act === "now") {
      const note = String((await req.json().catch(() => ({}))).note || "вручную").replace(/[<>\n]/g, " ").slice(0, 60), last = (await cfg()).last;
      if (!me.full && last && Date.now() - Date.parse(last.at) < 60e3) return out({ ok: true, name: last.name, size: last.size, tg: last.tg, err: last.err });
      return out(await run(note, me, false));
    }
    if (act === "xlsx") {
      if (!me.bak) return out({ error: "Нет права «Бэкап»" });
      const b = new Uint8Array(await req.arrayBuffer());
      if (b.length < 100 || b.length > 49e6 || b[0] !== 0x50 || b[1] !== 0x4b) return out({ error: "Это не файл Excel" });
      const name = "thermo_arxiv_" + stamp() + ".xlsx", c = await cfg();
      await save(name, b, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      const err = await send(c.chat, name, b, "📊 Thermo — Excel-архив " + ru(tash()) + " · " + (me.name || me.username));
      await audit(me, "Excel-архив", name + " · " + mb(b.length) + " · Supabase" + (err ? " · в Telegram не ушёл: " + err : " + Telegram"));
      return out({ ok: true, name, tg: !err, err });
    }
    if (act === "list") { const c = await cfg(); return out({ ok: true, last: c.last && { name: c.last.name, at: c.last.at, size: c.last.size, tg: c.last.tg, err: c.last.err }, files: me.full ? await list() : null }); }
    if (act === "get") { // для восстановления — только руководителю
      const name = String((await req.json().catch(() => ({}))).name || "");
      if (!me.full || !/\.json\.gz$/.test(name) || !NAME.test(name)) return out({ error: "Нет прав на это действие" });
      return new Response((await sto("GET", "object/" + BUCKET + "/" + name)).body, { headers: { ...H, "content-type": "application/octet-stream" } });
    }
    return out({ error: "bad" }, 400);
  } catch (e) { console.error("backup", act, String(e)); return out({ error: "Бэкап не сделан: " + String((e as Error).message || e).slice(0, 200) }); }
});
