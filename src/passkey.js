// Вход по Face ID / отпечатку / Windows Hello (WebAuthn). Сервер — supabase/functions/passkey, таблицы — supabase/secure/11_passkeys.sql.
// На устройстве хранится только отметка «включено» и id ключа; лицо и отпечаток проверяет сама система.
import { getSession } from "./db.js";
import { TEST, TEST_DB } from "./testmode.js";

const URL0 = (TEST ? TEST_DB.url : import.meta.env.VITE_SUPABASE_URL) + "/functions/v1/passkey";
const KEY = "te:fid";
const enc = (buf) => { let s = ""; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const dec = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)).buffer;

// отметки: { uid: { cred, name, username } }
export const fidAll = () => { try { const o = JSON.parse(localStorage.getItem(KEY) || "{}"); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; } };
export const fidOn = (uid) => !!(uid && fidAll()[uid]);
export const fidSet = (u, cred, tr) => { try { localStorage.setItem(KEY, JSON.stringify({ ...fidAll(), [u.id]: { cred, tr: tr || (fidAll()[u.id] || {}).tr || null, name: u.name || "", username: u.username || "" } })); } catch (e) {} };
export const fidDrop = (uid) => { try { const o = fidAll(); delete o[uid]; localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) {} };

const UA = () => navigator.userAgent || "";
const isIpad = () => navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
export const fidName = () => (/iPhone|iPad|iPod/.test(UA()) || isIpad() ? "Face ID" : /Android/.test(UA()) ? "отпечатку или лицу" : /Windows/.test(UA()) ? "Windows Hello" : /Mac/.test(UA()) ? "Touch ID" : "биометрии");
export const fidDevice = () => { const u = UA(), b = /YaBrowser/.test(u) ? "Яндекс" : /EdgA?\//.test(u) ? "Edge" : /Chrome|CriOS/.test(u) ? "Chrome" : /Firefox|FxiOS/.test(u) ? "Firefox" : "Safari";
  return (/iPhone/.test(u) ? "iPhone" : /iPad/.test(u) || isIpad() ? "iPad" : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac/.test(u) ? "Mac" : "Устройство") + " · " + b; };
// "own" — на устройстве есть Face ID / отпечаток / Windows Hello; "ext" — своего нет (не настроен), но браузер умеет ключи с телефона; "" — никак
export async function fidSupported() {
  try {
    if (!window.PublicKeyCredential || !navigator.credentials) return "";
    return (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) ? "own" : "ext";
  } catch (e) { return ""; }
}

const ERR = {
  session: "Сессия закончилась — войдите заново", unknown: "Этот вход больше не действует — войдите с паролем", disabled: "Аккаунт отключён",
  limit: "Уже 10 устройств — удалите лишние", server: "Нет связи с базой данных — попробуйте ещё раз", bad: "Проверка не прошла — попробуйте ещё раз",
};
export class FidError extends Error { constructor(code, msg) { super(msg || ERR[code] || ERR.bad); this.code = code; } }
async function call(act, body = {}) {
  let r, j;
  try {
    const t = getSession();
    r = await fetch(URL0, { method: "POST", headers: { "content-type": "application/json", ...(t && !/^auth/.test(act) ? { "x-te-session": t } : {}) }, body: JSON.stringify({ act, ...body }) });
    j = await r.json();
  } catch (e) { throw new FidError("server"); }
  if (!j || j.error || !r.ok) throw new FidError((j && j.error) || "server");
  return j;
}
// отказ системы: человек нажал «Отмена», лицо не узнано, вышло время
const sysErr = (e) => (e instanceof FidError ? e : e && e.name === "NotAllowedError" ? new FidError("cancel", "Не подтверждено — попробуйте ещё раз или войдите с паролем")
  : e && e.name === "SecurityError" ? new FidError("site", "Работает только на основном адресе программы") : new FidError("sys", "Устройство не дало подтвердить вход: " + ((e && e.message) || e)));

// any — ключ не на этом устройстве, а на телефоне (QR) или в менеджере паролей браузера
export async function fidEnable(u, any = false) {
  try {
    const { options: o } = await call("regOptions", { any });
    const c = await navigator.credentials.create({ publicKey: { ...o, challenge: dec(o.challenge), user: { ...o.user, id: dec(o.user.id) }, excludeCredentials: (o.excludeCredentials || []).map((x) => ({ ...x, id: dec(x.id) })) } });
    const r = c.response;
    const j = await call("regVerify", { device: fidDevice(), response: { id: c.id, rawId: enc(c.rawId), type: c.type, clientExtensionResults: {}, authenticatorAttachment: c.authenticatorAttachment || undefined,
      response: { clientDataJSON: enc(r.clientDataJSON), attestationObject: enc(r.attestationObject), transports: r.getTransports ? r.getTransports() : [] } } });
    fidSet(u, j.id, r.getTransports ? r.getTransports() : null);
    return j.id;
  } catch (e) { throw sysErr(e); }
}
// вход: { user, token }. uid — чей вход открываем (ключ этого человека на этом устройстве)
export async function fidLogin(uid) {
  const f = fidAll()[uid];
  try {
    const { options: o } = await call("authOptions", { cred: f && f.cred });
    const c = await navigator.credentials.get({ publicKey: { ...o, challenge: dec(o.challenge), allowCredentials: (o.allowCredentials || []).map((x) => ({ type: "public-key", id: dec(x.id), transports: (f && f.tr && f.tr.length ? f.tr : ["internal", "hybrid"]) })) } });
    const r = c.response;
    const j = await call("authVerify", { response: { id: c.id, rawId: enc(c.rawId), type: c.type, clientExtensionResults: {}, authenticatorAttachment: c.authenticatorAttachment || undefined,
      response: { clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData), signature: enc(r.signature), userHandle: r.userHandle ? enc(r.userHandle) : undefined } } });
    if (uid && j.user.id !== uid) throw new FidError("bad");
    fidSet(j.user, j.id);
    return j;
  } catch (e) {
    const x = sysErr(e);
    if (x.code === "unknown" && uid) fidDrop(uid); // устройство удалили из списка — дальше только пароль
    throw x;
  }
}
export const fidList = async () => (await call("list")).list || [];
export const fidRemove = (id) => call("remove", { id });
