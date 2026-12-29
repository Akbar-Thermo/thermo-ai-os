import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { createHash } from "node:crypto";
import { makeHandler } from "./core.mjs";

const env = (k: string) => (Deno.env.get(k) || "").trim();
const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
// тот же бот и тот же секрет, что у функции zakaz (index.js)
const TOKEN = env("ZAKAZ_BOT_TOKEN").replace(/\s+/g, "").replace(/^["'`]+|["'`]+$/g, "").replace(/^bot(?=\d)/i, "");
const botSecret = TOKEN ? createHash("sha256").update("thermo-zakaz:" + TOKEN).digest("hex").slice(0, 48) : "";
const ok = (r: any) => { if (r.error) throw new Error(r.error.message); return r.data; };
const one = (r: any) => (ok(r) || [])[0] || null;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
async function tg(method: string, payload: any) {
  const r = await fetch("https://api.telegram.org/bot" + TOKEN + "/" + method, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(method + ": " + (j.description || r.status));
}
const send = (id: string, text: string, kb: any) => tg("sendMessage", { chat_id: id, text, reply_markup: { inline_keyboard: kb } });
const edit = async (cq: any, text: string) => { const m = cq.message; if (m) try { await tg("editMessageText", { chat_id: m.chat.id, message_id: m.message_id, text }); } catch (e) { console.error("face edit", String(e)); } };

// уборка — после ответа: человек её не ждёт
const later = (p: Promise<unknown>) => { const q = p.catch((e) => console.error("face later", String(e))); try { (globalThis as any).EdgeRuntime.waitUntil(q); } catch (_) { /* нет — просто идёт сама */ } };

const db = {
  async user(id: string) { return one(await sb.from("users").select("*").eq("id", id).limit(1)); },
  async session(tok: string) { const s = one(await sb.from("te_sessions").select("user_id").eq("token", tok).gt("expires_at", new Date().toISOString()).limit(1)); return s ? await db.user(s.user_id) : null; },
  async faces() { return ok(await sb.from("te_faces").select("*")) || []; },
  async setFace(user_id: string, descs: any) { const t = new Date().toISOString(); ok(await sb.from("te_faces").upsert({ user_id, descs, consent_at: t, created_at: t })); },
  async dropFace(user_id: string) { ok(await sb.from("te_faces").delete().eq("user_id", user_id)); },
  async dev(user_id: string, hash: string) { return one(await sb.from("te_face_dev").select("*").eq("user_id", user_id).eq("hash", hash).limit(1)); },
  async devs(user_id: string | null) { let q = sb.from("te_face_dev").select("*").order("created_at"); if (user_id) q = q.eq("user_id", user_id); return ok(await q) || []; },
  async addDev(d: any) { return one(await sb.from("te_face_dev").upsert(d, { onConflict: "user_id,hash" }).select("*")); },
  async dropDevs(ids: string[], keep: string) {
    if (!ids.length) return;
    ok(await sb.from("te_face_dev").delete().in("id", ids));
    const t = (ok(await sb.from("te_face_sess").delete().in("dev_id", ids).select("token")) || []).map((x: any) => x.token).filter((x: string) => x !== keep);
    if (t.length) ok(await sb.from("te_sessions").delete().in("token", t));
  },
  async addSession(s: any, dev_id: string) {
    ok(await sb.from("te_sessions").insert(s));
    ok(await sb.from("te_face_sess").insert({ token: s.token, dev_id }));
    later((async () => {
    ok(await sb.from("te_face_dev").update({ last_used_at: new Date().toISOString() }).eq("id", dev_id));
    // каждый вход — новая сессия: недельной давности с этого устройства убираем
    const old = (ok(await sb.from("te_face_sess").delete().eq("dev_id", dev_id).lt("created_at", ago(7 * 864e5)).select("token")) || []).map((x: any) => x.token);
    if (old.length) ok(await sb.from("te_sessions").delete().in("token", old));
    })());
  },
  async tries(k: string, ms: number) { const r = await sb.from("te_face_try").select("id", { count: "exact", head: true }).eq("k", k).gt("at", ago(ms)); ok(r); return r.count || 0; },
  async addTry(k: string) { ok(await sb.from("te_face_try").delete().lt("at", ago(864e5))); ok(await sb.from("te_face_try").insert({ k })); },
  async tgOf(uid: string) {
    const r = one(await sb.from("requests").select("lines").eq("mode", "te_tgusers").limit(1)), l = (r && r.lines && r.lines.links) || {};
    return Object.keys(l).find((id) => l[id] && l[id].user_id === uid && /^\d+$/.test(id)) || null;
  },
  async recentReqs(uid: string, ms: number) { ok(await sb.from("te_face_req").delete().lt("created_at", ago(7 * 864e5))); return ok(await sb.from("te_face_req").select("*").eq("user_id", uid).gt("created_at", ago(ms))) || []; },
  async addReq(q: any) { return one(await sb.from("te_face_req").insert(q).select("*")); },
  async req(id: string) { return one(await sb.from("te_face_req").select("*").eq("id", id).limit(1)); },
  // смена состояния только из ожидаемого — одно «Да» открывает один вход
  async setReq(id: string, from: string, to: string) { return (ok(await sb.from("te_face_req").update({ status: to }).eq("id", id).eq("status", from).select("id")) || []).length === 1; },
};
Deno.serve(makeHandler({ db, send, edit, botSecret, origins: ["https://thermo-ai-os.vercel.app"] }));
