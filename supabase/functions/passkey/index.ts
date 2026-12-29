import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import * as lib from "npm:@simplewebauthn/server@14.2.1";
import { makeHandler, CHAL_TTL } from "./core.mjs";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const ok = (r: any) => { if (r.error) { const e: any = new Error(r.error.message); e.db = true; throw e; } return r.data; };
const one = (r: any) => (ok(r) || [])[0] || null;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const db = {
  async user(id: string) { return one(await sb.from("users").select("*").eq("id", id).limit(1)); },
  async session(tok: string) {
    const s = one(await sb.from("te_sessions").select("user_id").eq("token", tok).gt("expires_at", new Date().toISOString()).limit(1));
    return s ? await db.user(s.user_id) : null;
  },
  async addChal(challenge: string, kind: string, user_id: string | null) {
    ok(await sb.from("te_passkey_chal").delete().lt("at", ago(CHAL_TTL)));
    ok(await sb.from("te_passkey_chal").insert({ challenge, kind, user_id }));
  },
  // задание забирается одним запросом (delete … returning) — второй раз его использовать нельзя
  async takeChal(challenge: string, kind: string, user_id: string | null, ttl: number) {
    let q = sb.from("te_passkey_chal").delete().eq("challenge", challenge).eq("kind", kind).gt("at", ago(ttl));
    q = user_id ? q.eq("user_id", user_id) : q.is("user_id", null);
    return (ok(await q.select("challenge")) || []).length === 1;
  },
  async cred(id: string) { return one(await sb.from("te_passkeys").select("*").eq("id", id).limit(1)); },
  async credsOf(uid: string) { return ok(await sb.from("te_passkeys").select("*").eq("user_id", uid).order("created_at")); },
  async allCreds() { return ok(await sb.from("te_passkeys").select("*").order("created_at")); },
  async addCred(c: any) { ok(await sb.from("te_passkeys").insert(c)); },
  async used(id: string, counter: number) { ok(await sb.from("te_passkeys").update({ counter, last_used_at: new Date().toISOString() }).eq("id", id)); },
  async addSession(s: any, cred_id: string) {
    ok(await sb.from("te_sessions").insert(s));
    ok(await sb.from("te_passkey_sess").insert({ token: s.token, cred_id }));
    // каждый вход по лицу — новая сессия: недельной давности и старше этого устройства убираем
    const old = ok(await sb.from("te_passkey_sess").delete().eq("cred_id", cred_id).lt("created_at", ago(7 * 864e5)).select("token")) || [];
    if (old.length) ok(await sb.from("te_sessions").delete().in("token", old.map((x: any) => x.token)));
  },
  async dropCred(id: string, keep: string) {
    ok(await sb.from("te_passkeys").delete().eq("id", id));
    const t = (ok(await sb.from("te_passkey_sess").delete().eq("cred_id", id).select("token")) || []).map((x: any) => x.token).filter((x: string) => x !== keep);
    if (t.length) ok(await sb.from("te_sessions").delete().in("token", t));
  },
};
Deno.serve(makeHandler({ db, lib, rpID: "thermo-ai-os.vercel.app", origins: ["https://thermo-ai-os.vercel.app"] }));
