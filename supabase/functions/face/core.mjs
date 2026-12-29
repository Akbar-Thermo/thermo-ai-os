/* Вход по лицу. Лицо сравнивает сервер, но одного лица мало: слепок можно снять и с чужой фотографии.
   Поэтому вход открывается только на устройстве, которое этот человек уже подтвердил: вошёл там паролем или один раз набрал свой облачный пароль
   (просьба руководителя 29.12.2026: облачный пароль на месте вместо Telegram и отдельного ПИНа). 5 неверных подряд — дальше только обычный вход.
   db — см. index.ts; edit(cq, text) — старые кнопки «Да / Нет» в Telegram. */
// расстояния — для слепков SFace (длина вектора 1). Проверено на 455 тыс. пар чужих лиц: ближе 1.0 — ни одной, свои — 95% даже по одному случайному фото.
export const CLOUD_TRY = 10, CLOUD_BAD = 5, SESS_TTL = 30 * 864e5, MAX_DIST = 1.0, MARGIN = 0.08, SAME = 0.9, SPREAD = 0.7, TRY_WIN = 15 * 60e3, TRY_MAX = 20, IP_MAX = 80; // в офисе у всех один адрес, а камера включается сама — на адрес запас больше
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
const rnd = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
const okUser = (u) => !!u && u.status === "active" && u.role !== "staff";
const isDesc = (d) => Array.isArray(d) && d.length === 128 && d.every((x) => typeof x === "number" && Number.isFinite(x)) && Math.abs(Math.hypot(...d) - 1) < 0.01; // слепки прежней сети (длина 1.2–1.7) не принимаем
const isDescs = (a, min, max) => Array.isArray(a) && a.length >= min && a.length <= max && a.every(isDesc);
const isDev = (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const isUuid = (s) => typeof s === "string" && /^[0-9a-f-]{36}$/i.test(s);
export const dist = (a, b) => { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };
const mean = (l) => l[0].map((_, i) => l.reduce((a, d) => a + d[i], 0) / l.length);
const spread = (l) => { const m = mean(l); return Math.max(...l.map((d) => dist(d, m))); };
// расстояние до человека: среднее по кадрам, от каждого кадра — до ближайшего из записанных
const toFace = (descs, face) => descs.reduce((a, d) => a + Math.min(...face.map((f) => dist(d, f))), 0) / descs.length;
const real = (l) => l.map((f) => ({ ...f, descs: (f.descs || []).filter(isDesc) })).filter((f) => f.descs.length); // записанные прежней сетью — как будто лица нет, запишут заново
export const nearest = (descs, faces) => faces.map((f) => ({ user_id: f.user_id, d: toFace(descs, f.descs) })).sort((a, b) => a.d - b.d);

export function makeHandler({ db: db0, edit, origins, botSecret }) {
  const db = { ...db0, faces: async () => real(await db0.faces()) };
  const cors = (origin) => ({ "access-control-allow-origin": origins.includes(origin) ? origin : origins[0], "access-control-allow-headers": "content-type, x-te-session", "access-control-allow-methods": "POST, OPTIONS", "vary": "origin", "content-type": "application/json", "cache-control": "no-store" });
  const dv = (b) => String(b.device || "Устройство").replace(/[<>&\n]/g, " ").slice(0, 60);
  // Облачные пароли живут только здесь (te_face_pin), сайт их хэшей не видит (29.12.2026; раньше — requests te_2fa, читал любой вошедший)
  const cloudHash = (uid, pw) => sha("thermo:te2fa:" + uid + ":" + pw);
  const open = async (u, dev) => {
    const token = rnd(32);
    await db.addSession({ token, user_id: u.id, role: u.role, expires_at: new Date(Date.now() + SESS_TTL).toISOString() }, dev.id);
    const { pass_hash, need_seed_pass, ...user } = u;
    return { token, user };
  };
  // облачный пароль вошедшего человека: 10 проверок за 15 минут; попытка засчитывается до проверки — разом много не перебрать
  const cloudTry = async (me, pass, hash) => {
    const k = "c:" + me.id;
    await db.addTry(k);
    if ((await db.tries(k, TRY_WIN)) > CLOUD_TRY) return "cloudwait";
    if (typeof pass !== "string" || pass.length > 200 || (await cloudHash(me.id, pass)) !== hash) return "cloud";
    await db.clearTry(k);
    return "";
  };
  const acts = {
    async ping() { return { ok: true }; }, // разбудить функцию заранее
    // записать своё лицо: только из открытой программы
    async enroll(b, me) {
      if (!me) return { error: "session" };
      if (b.consent !== true || !isDescs(b.descs, 4, 8) || !isDev(b.dev)) return { error: "bad" };
      if (spread(b.descs) > SPREAD) return { error: "blur" };
      const all = await db.faces(), mine = all.find((f) => f.user_id === me.id);
      const near = nearest(b.descs, all.filter((f) => f.user_id !== me.id))[0];
      if (near && near.d < SAME) return { error: "taken" };
      // тот же человек записывается ещё раз (другой свет, очки) — снимки добавляются, узнаёт надёжнее
      const add = b.descs.map((d) => d.map((x) => Math.round(x * 1e5) / 1e5));
      await db.setFace(me.id, mine && toFace(b.descs, mine.descs) < MAX_DIST ? [...mine.descs, ...add].slice(-18) : add);
      await db.addDev({ user_id: me.id, hash: await sha(b.dev), device: dv(b) });
      return { ok: true };
    },
    async login(b, me, tok, ip) {
      if (!isDescs(b.descs, 1, 6) || !isDev(b.dev)) return { error: "bad" };
      const hash = await sha(b.dev), keys = ["d:" + hash, "i:" + ip];
      const [t1, t2, all] = await Promise.all([db.tries(keys[0], TRY_WIN), db.tries(keys[1], TRY_WIN), db.faces()]);
      if (t1 >= TRY_MAX || t2 >= IP_MAX) return { error: "locked" };
      const fail = async (e) => { await Promise.all(keys.map((k) => db.addTry(k))); return { error: e }; };
      if (spread(b.descs) > SPREAD) return { error: "blur" };
      let l = nearest(b.descs, all);
      if (isUuid(b.uid)) l = l.slice().sort((x, y) => (y.user_id === b.uid) - (x.user_id === b.uid)); // выбран аккаунт — сверяем с ним
      const best = l[0], next = l.slice(1).reduce((a, x) => Math.min(a, x.d), 9);
      if (!best || best.d > MAX_DIST || next - best.d < MARGIN) return fail("nomatch");
      const [u, dev] = await Promise.all([db.user(best.user_id), db.dev(best.user_id, hash)]);
      if (!okUser(u)) return fail("nomatch");
      if (dev) { console.log("face ok", dv(b), Number(b.ms) || 0, "ms"); return { ...(await open(u, dev)), ok: true }; } // мс от открытия программы до лица — видно, где медленно
      // новое устройство — лица мало, нужен облачный пароль этого человека; имя до ответа не говорим
      const { hash: hash0 = "", bad = 0 } = (await db.cloud(u.id)) || {};
      if (!hash0) return { error: "password" };
      if (bad >= CLOUD_BAD) return { error: "cloudlock" };
      if (b.pass === undefined) return { cloud: true };
      if (typeof b.pass !== "string" || !b.pass || b.pass.length > 200) return { error: "bad" };
      if (!(await db.badAdd(u.id, bad))) return { error: "server" }; // попытка засчитывается до проверки: разом много вариантов не проверить
      if ((await cloudHash(u.id, b.pass)) !== hash0) { await fail("cloud"); const left = CLOUD_BAD - bad - 1; return left > 0 ? { error: "cloud", left } : { error: "cloudlock" }; }
      await db.badReset(u.id);
      return { ...(await open(u, await db.addDev({ user_id: u.id, hash, device: dv(b) }))), ok: true };
    },
    // есть ли у меня облачный пароль; кто ведёт аккаунты — у кого он вообще есть (без хэшей)
    async cloudinfo(b, me) {
      if (!me) return { error: "session" };
      const [c, r] = await Promise.all([db.cloud(me.id), db.rights(me.id)]);
      return { ok: true, has: !!(c && c.hash), ...(r.full || r.acc ? { ids: await db.cloudIds() } : {}) };
    },
    // { pass, check } — проверить; { pass, old } — сменить; { pass } — создать, если ещё нет (есть — только проверить)
    async cloud(b, me) {
      if (!me) return { error: "session" };
      const c = await db.cloud(me.id), has = !!(c && c.hash);
      if (!has && b.check) return { error: "nocloud" }; // сбросили, пока человек вводил
      if (has) {
        const e = await cloudTry(me, b.old === undefined ? b.pass : b.old, c.hash);
        if (e) return { error: e };
        if (b.old === undefined) return { ok: true };
      }
      if (typeof b.pass !== "string" || b.pass.length < 4 || b.pass.length > 200) return { error: "bad" };
      await db.setCloud(me.id, await cloudHash(me.id, b.pass));
      return { ok: true };
    },
    // сбросить облачный пароль: руководитель — любой; право «Аккаунты» — любой, кроме руководителей
    async cloudreset(b, me) {
      if (!me) return { error: "session" };
      if (!isUuid(b.uid)) return { error: "bad" };
      const [r, t] = await Promise.all([db.rights(me.id), db.rights(b.uid)]);
      if (!(r.full || (r.acc && !t.full))) return { error: "rights" };
      await db.setCloud(b.uid, "");
      return { ok: true };
    },
    // вошли паролем: записано ли лицо; если да и есть камера — это устройство теперь своё
    async trust(b, me, tok) {
      if (!me) return { error: "session" };
      const on = (await db.faces()).some((f) => f.user_id === me.id);
      if (on && isDev(b.dev) && b.cam === true) { const h = await sha(b.dev); if (!(await db.dev(me.id, h))) await db.addDev({ user_id: me.id, hash: h, device: dv(b) }); }
      if (((await db.cloud(me.id)) || {}).bad && (await db.freshPass(tok))) await db.badReset(me.id); // только что вошёл паролем — счётчик неверных облачных паролей с нуля
      return { ok: true, on };
    },
    async list(b, me) {
      if (!me) return { error: "session" };
      const boss = me.role === "boss", hash = isDev(b.dev) ? await sha(b.dev) : "";
      const devs = await db.devs(boss ? null : me.id), faces = (await db.faces()).filter((f) => boss || f.user_id === me.id);
      return { faces: faces.map((f) => ({ user_id: f.user_id, created_at: f.created_at })), 
        devs: devs.map((d) => ({ id: d.id, user_id: d.user_id, device: d.device, created_at: d.created_at, last_used_at: d.last_used_at, cur: d.user_id === me.id && d.hash === hash })) };
    },
    async remove(b, me, tok) {
      if (!me || !isUuid(b.id)) return { error: "session" };
      const d = (await db.devs(null)).find((x) => x.id === b.id);
      if (!d || (d.user_id !== me.id && me.role !== "boss")) return { error: "bad" };
      await db.dropDevs([d.id], tok);
      return { ok: true };
    },
    // стереть слепок лица (свой; руководитель — любой) вместе с устройствами
    async forget(b, me, tok) {
      if (!me) return { error: "session" };
      const uid = isUuid(b.uid) ? b.uid : me.id;
      if (uid !== me.id && me.role !== "boss") return { error: "bad" };
      await db.dropFace(uid);
      await db.dropDevs((await db.devs(uid)).map((d) => d.id), tok);
      return { ok: true };
    },
  };
  // кнопки «Да / Нет» в старых сообщениях Telegram: больше не нужны
  const fromBot = async (b) => { await edit(b.cq || {}, "Вход на новом устройстве теперь подтверждается облачным паролем прямо в программе."); return { text: "Теперь нужен облачный пароль" }; };
  return async (req) => {
    const origin = req.headers.get("origin") || "", H = cors(origin);
    const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: H });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: H });
    const bot = !!botSecret && req.headers.get("x-te-bot") === botSecret;
    if (req.method !== "POST" || (!bot && !origins.includes(origin))) return out({ error: "forbidden" }, 403);
    let b;
    try { const t = await req.text(); if (t.length > 60000) return out({ error: "bad" }, 413); b = JSON.parse(t); } catch (e) { return out({ error: "bad" }, 400); }
    try {
      if (bot) return out(await fromBot(b));
      const f = b && Object.prototype.hasOwnProperty.call(acts, b.act) ? acts[b.act] : null;
      if (!f) return out({ error: "bad" }, 400);
      const tok = req.headers.get("x-te-session") || "";
      const me = tok && b.act !== "login" ? await db.session(tok) : null;
      return out(await f(b, okUser(me) ? me : null, tok, (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().slice(0, 60)));
    } catch (e) { console.error("face", b && b.act, e && e.message); return out({ error: "server" }, 500); }
  };
}
