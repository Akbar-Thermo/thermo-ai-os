/* Вход по Face ID / отпечатку / Windows Hello (WebAuthn). Логика без привязки к базе: db — см. index.ts, lib — @simplewebauthn/server.
   Правила: задание (challenge) одноразовое и живёт 5 минут; лицо/отпечаток обязательны (userVerification: required);
   включить можно только с живой сессией; вход выдаёт такую же сессию, как te_login, и только активному аккаунту. */
export const CHAL_TTL = 5 * 60e3, SESS_TTL = 30 * 864e5;
const b64u = (u8) => { let s = ""; for (const b of u8) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
const isId = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{8,1400}$/.test(s);
const okUser = (u) => !!u && u.status === "active" && u.role !== "staff";

export function makeHandler({ db, lib, rpID, origins, rpName = "Thermo Engineering" }) {
  const cors = (origin) => ({ "access-control-allow-origin": origins.includes(origin) ? origin : origins[0], "access-control-allow-headers": "content-type, x-te-session", "access-control-allow-methods": "POST, OPTIONS", "vary": "origin", "content-type": "application/json", "cache-control": "no-store" });
  const acts = {
    async regOptions(b, me) {
      if (!me) return { error: "session" };
      const mine = await db.credsOf(me.id);
      if (mine.length >= 10) return { error: "limit" };
      const o = await lib.generateRegistrationOptions({
        rpName, rpID, userID: new TextEncoder().encode(me.id), userName: me.username, userDisplayName: me.name || me.username,
        attestationType: "none", authenticatorSelection: { ...(b.any ? {} : { authenticatorAttachment: "platform" }), residentKey: "required", userVerification: "required" },
      });
      await db.addChal(o.challenge, "reg", me.id);
      return { options: o };
    },
    async regVerify(b, me) {
      if (!me) return { error: "session" };
      const v = await lib.verifyRegistrationResponse({ response: b.response, expectedOrigin: origins, expectedRPID: rpID, requireUserVerification: true,
        expectedChallenge: (c) => db.takeChal(c, "reg", me.id, CHAL_TTL) });
      if (!v.verified) return { error: "bad" };
      const c = v.registrationInfo.credential, old = await db.cred(c.id);
      if (old) return { error: "exists" };
      await db.addCred({ id: c.id, user_id: me.id, public_key: b64u(c.publicKey), counter: c.counter || 0, transports: (c.transports || []).slice(0, 8), device: String(b.device || "").slice(0, 60) });
      return { ok: true, id: c.id };
    },
    async authOptions(b) {
      const o = await lib.generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: isId(b.cred) ? [{ id: b.cred, transports: ["internal"] }] : [] });
      await db.addChal(o.challenge, "auth", null);
      return { options: o };
    },
    async authVerify(b) {
      const id = b.response && b.response.id;
      if (!isId(id)) return { error: "bad" };
      const c = await db.cred(id);
      if (!c) return { error: "unknown" };
      const v = await lib.verifyAuthenticationResponse({ response: b.response, expectedOrigin: origins, expectedRPID: rpID, requireUserVerification: true,
        expectedChallenge: (x) => db.takeChal(x, "auth", null, CHAL_TTL),
        credential: { id: c.id, publicKey: unb64u(c.public_key), counter: Number(c.counter) || 0, transports: c.transports || undefined } });
      if (!v.verified) return { error: "bad" };
      const u = await db.user(c.user_id);
      if (!okUser(u)) return { error: "disabled" };
      const token = hex(32);
      await db.used(c.id, v.authenticationInfo.newCounter);
      await db.addSession({ token, user_id: u.id, role: u.role, expires_at: new Date(Date.now() + SESS_TTL).toISOString() }, c.id);
      const { pass_hash, need_seed_pass, ...user } = u;
      return { token, user, id: c.id };
    },
    // свои устройства; руководителю — всех (сотрудник потерял телефон)
    async list(b, me) {
      if (!me) return { error: "session" };
      const l = me.role === "boss" ? await db.allCreds() : await db.credsOf(me.id);
      return { list: l.map(({ id, user_id, device, created_at, last_used_at }) => ({ id, user_id, device, created_at, last_used_at })) };
    },
    async remove(b, me, tok) {
      if (!me) return { error: "session" };
      const c = isId(b.id) ? await db.cred(b.id) : null;
      if (!c || (c.user_id !== me.id && me.role !== "boss")) return { error: "unknown" };
      await db.dropCred(c.id, tok); // входы этого устройства закрываются, кроме того, с которого удаляют
      return { ok: true };
    },
  };
  return async (req) => {
    const origin = req.headers.get("origin") || "", H = cors(origin);
    const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: H });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: H });
    if (req.method !== "POST" || !origins.includes(origin)) return out({ error: "forbidden" }, 403);
    let b;
    try { const t = await req.text(); if (t.length > 40000) return out({ error: "bad" }, 413); b = JSON.parse(t); } catch (e) { return out({ error: "bad" }, 400); }
    const f = b && Object.prototype.hasOwnProperty.call(acts, b.act) ? acts[b.act] : null;
    if (!f) return out({ error: "bad" }, 400);
    try {
      const tok = req.headers.get("x-te-session") || "";
      const me = tok && !/^auth/.test(b.act) ? await db.session(tok) : null;
      return out(await f(b, okUser(me) ? me : null, tok));
    } catch (e) {
      console.error("passkey", b.act, e && e.message);
      return out({ error: e && e.db ? "server" : "bad" }, e && e.db ? 500 : 200);
    }
  };
}
