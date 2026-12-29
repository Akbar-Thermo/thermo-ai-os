// Вход по лицу через камеру. Сервер — supabase/functions/face, таблицы — supabase/secure/12_faces.sql.
// Камера и распознавание работают в браузере; на сервер уходит числовой слепок (128 чисел), фото никуда не отправляется.
import { getSession } from "./db.js";
import { TEST, TEST_DB } from "./testmode.js";

const URL0 = (TEST ? TEST_DB.url : import.meta.env.VITE_SUPABASE_URL) + "/functions/v1/face";
const KEY = "te:face", DEV = "te:face-dev";
// отметки «на этом устройстве вход по лицу»: { uid: { name, username } }
export const fidAll = () => { try { const o = JSON.parse(localStorage.getItem(KEY) || "{}"); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; } };
export const fidOn = (uid) => !!(uid && fidAll()[uid]);
export const fidSet = (u) => { try { localStorage.setItem(KEY, JSON.stringify({ ...fidAll(), [u.id]: { name: u.name || "", username: u.username || "" } })); } catch (e) {} };
export const fidDrop = (uid) => { try { const o = fidAll(); delete o[uid]; localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) {} };
// метка устройства — случайная, сервер хранит только её хэш
const devKey = () => {
  let k = null; try { k = localStorage.getItem(DEV); } catch (e) {}
  if (!/^[0-9a-f]{64}$/.test(k || "")) { k = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join(""); try { localStorage.setItem(DEV, k); } catch (e) {} }
  return k;
};
const devName = () => {
  const u = navigator.userAgent || "", ipad = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  const b = /YaBrowser/.test(u) ? "Яндекс" : /EdgA?\//.test(u) ? "Edge" : /Chrome|CriOS/.test(u) ? "Chrome" : /Firefox|FxiOS/.test(u) ? "Firefox" : "Safari";
  return (/iPhone/.test(u) ? "iPhone" : /iPad/.test(u) || ipad ? "iPad" : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac/.test(u) ? "Mac" : "Устройство") + " · " + b;
};
export async function hasCam() { try { return (await navigator.mediaDevices.enumerateDevices()).some((d) => d.kind === "videoinput"); } catch (e) { return false; } }

const ERR = {
  session: "Сессия закончилась — войдите заново", nomatch: "Лицо не узнано. Попробуйте при хорошем свете или войдите с паролем", blur: "Кадры получились нечёткими — попробуйте ещё раз",
  password: "Устройство новое, а облачный пароль у вас ещё не создан. Войдите один раз с обычным паролем", taken: "Это лицо уже записано в другом аккаунте. Сначала удалите его там",
  cloudwait: "Слишком много попыток — подождите 15 минут", nocloud: "Облачный пароль сброшен — создайте новый", rights: "Нет прав на это действие",
  cloud: "Неверный облачный пароль", cloudlock: "Облачный пароль введён неверно 5 раз. Войдите с обычным паролем",
  locked: "Слишком много попыток — подождите 15 минут или войдите с паролем",
  server: "Нет связи с базой данных — попробуйте ещё раз", bad: "Не получилось — попробуйте ещё раз",
};
export class FaceError extends Error { constructor(code, left) { super((ERR[code] || ERR.bad) + (left ? ". Осталось попыток: " + left : "")); this.code = code; } }
export async function faceCall(act, body = {}) {
  let r, j;
  try {
    const t = getSession(), open = act === "login";
    r = await fetch(URL0, { method: "POST", headers: { "content-type": "application/json", ...(t && !open ? { "x-te-session": t } : {}) }, body: JSON.stringify({ act, dev: devKey(), device: devName(), ...body }) });
    j = await r.json();
  } catch (e) { throw new FaceError("server"); }
  if (!j || j.error || !r.ok) throw new FaceError((j && j.error) || "server", j && j.left);
  return j;
}

// ---- распознавание: в отдельном потоке (face-core.js), библиотека и модели ~11 МБ — только когда понадобились ----
// сколько мс от открытия программы до каждого шага: видно в логах сервера, где тормозит (faceWhy "ok-…")
export const FT = {};
export const faceMark = (k) => { if (!(k in FT)) FT[k] = Math.round(performance.now()); };
let ENG = null, FREE = null, KILL = null;
// минуту никто не смотрит в камеру — отдаём память телефона (модели лежат в кэше браузера, поднимутся снова)
const alive = () => { clearTimeout(FREE); FREE = setTimeout(() => { if (KILL) { KILL(); KILL = null; ENG = null; } }, 60000); };
const mainEng = async () => {
  const c = await import("./face-core.js"); Object.assign(FT, { core: await c.load() }); faceMark("lib");
  return (v, fast) => c.shot(v, v.videoWidth, v.videoHeight, fast);
};
const workEng = async () => {
  const w = new Worker(new URL("./face.worker.js", import.meta.url), { type: "module" }), wait = new Map(); let n = 0;
  const ask = (img, fast) => new Promise((ok, no) => { const id = ++n; wait.set(id, { ok, no }); w.postMessage({ id, img, fast }, img ? [img] : []); });
  w.onmessage = (e) => { const { id, r, e: x } = e.data, q = wait.get(id); wait.delete(id); if (q) x ? q.no(new Error(x)) : q.ok(r); };
  w.onerror = () => { for (const q of wait.values()) q.no(new Error("worker")); wait.clear(); };
  try { FT.core = await ask(); faceMark("lib"); } catch (e) { w.terminate(); throw e; }
  KILL = () => w.terminate(); alive();
  let cv = null; // старый Safari не всегда отдаёт кадр прямо из видео — тогда через холст
  const grab = async (v) => {
    if (!cv) try { const b = await createImageBitmap(v); if (b.width) return b; } catch (e) {}
    if (!cv) { cv = document.createElement("canvas"); }
    cv.width = v.videoWidth; cv.height = v.videoHeight; cv.getContext("2d").drawImage(v, 0, 0); return createImageBitmap(cv);
  };
  return async (v, fast) => { alive(); return ask(await grab(v), fast); };
};
// видео → { desc } | { hint }; вызвать заранее = прогреть
export const faceLib = () => ENG || (ENG = (typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap !== "undefined" ? workEng().catch(mainEng) : mainEng()).catch((e) => { ENG = null; throw e; }));
// разбудить сервер входа, пока человек подносит лицо
export const faceWake = () => { fetch(URL0, { method: "POST", headers: { "content-type": "application/json" }, body: '{"act":"ping"}' }).catch(() => {}); };

// почему не получилось: короткий код в адресе запроса — виден в логах сервера (function_edge_logs), без имени и картинки
export const faceWhy = (w) => { try { fetch(URL0 + "?why=" + encodeURIComponent(String(w).slice(0, 200)), { method: "POST", headers: { "content-type": "application/json" }, body: '{"act":"ping"}' }).catch(() => {}); } catch (e) {} };

// Камера «не своя»: телефон через «Связь с Windows» (Windows Virtual Camera), OBS и т.п. — берём последней
const VIRT = /virtual|виртуальн|phone|телефон|droidcam|iriun|ivcam|epoccam|manycam|\bobs\b/i, CAM = "te:face-cam";
export const touchDev = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const camVirt = (label) => VIRT.test(label || "");
// своя камера на этом устройстве уже хоть раз показала лицо (телефон — всегда своя): только тогда вход держится на лице
export const camLast = () => { try { return localStorage.getItem(CAM) || ""; } catch (e) { return ""; } };
export const camSure = () => touchDev() || !!camLast();
export const camGood = (c) => { if (!c || !c.id || camVirt(c.label)) return; try { localStorage.setItem(CAM, c.id); } catch (e) {} };
export const camOf = (st) => { const t = st.getVideoTracks()[0]; return { id: (t.getSettings && t.getSettings().deviceId) || "", label: t.label || "" }; };
export async function camList() { try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId).map((d) => ({ id: d.deviceId, label: d.label || "" })); } catch (e) { return []; } }
// какую камеру включить вместо cur: на компьютере — последнюю рабочую, потом свою, потом виртуальную; null — менять не на что
export function camNext(list, cur, tried) {
  const rest = list.filter((c) => c.id !== cur.id && !tried.has(c.id)), last = camLast();
  return rest.find((c) => c.id === last) || rest.find((c) => !camVirt(c.label)) || rest[0] || null;
}
// Программа открывается, а входа на устройстве нет — камеру и распознавание включаем сразу, не дожидаясь экрана входа.
// Камеру — если она уже разрешена или на этом телефоне уже входят по лицу (Safari спрашивает разрешение каждый раз — пусть спросит сразу,
// пока грузится остальное); не понадобилась за 12 с — гаснет.
let EARLY = null;
export function faceEarly() {
  try { if (TEST || sessionStorage.getItem("te:token") || localStorage.getItem("te:token") || localStorage.getItem("te:session")) return; } catch (e) { return; }
  faceWake();
  hasCam().then(async (has) => {
    if (!has) return;
    faceLib().catch(() => {});
    if (!touchDev()) return; // на компьютере камеру выбирает FaceCam
    if (!Object.keys(fidAll()).length && (await navigator.permissions.query({ name: "camera" })).state !== "granted") return;
    if (EARLY === 0) return;
    const st = camOpen(); EARLY = st; await st;
    setTimeout(() => { if (EARLY === st) { EARLY = null; st.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {}); } }, 12000);
  }).catch(() => {});
}
export async function camOpen(id) {
  if (!id && EARLY) { const st = EARLY; EARLY = 0; try { const s = await st; if (s.getVideoTracks()[0].readyState === "live") return s; } catch (e) { if (e.why === "NotAllowedError") throw e; } } // запретили — второй раз подряд не спрашиваем
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error("Браузер не даёт доступ к камере — войдите с паролем"), { code: "cam" });
  const size = { width: { ideal: 640 }, height: { ideal: 480 } };
  faceMark("ask");
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: id ? { deviceId: { exact: id }, ...size } : { facingMode: "user", ...size } }); faceMark("cam"); return s; }
  catch (e) {
    throw Object.assign(new Error(e.name === "NotAllowedError" ? "Камера запрещена. Разрешите её для этого сайта: значок слева от адреса → «Камера» → «Разрешить»" : e.name === "NotFoundError" || e.name === "OverconstrainedError" ? "На этом устройстве нет камеры — войдите с паролем"
      : e.name === "NotReadableError" ? "Камера занята другой программой — закройте её и попробуйте ещё раз" : "Камера не включилась — войдите с паролем"), { code: "cam", why: e.name });
  }
}
// поток → <video>; true — пошли кадры, false — за ms ни одного
export async function camFrame(v, st, ms, on) {
  if (!v) return false;
  v.muted = true; v.srcObject = st; try { const p = v.play(); if (p) p.catch(() => {}); } catch (e) {}
  for (const t = Date.now(); on() && Date.now() - t < ms; ) { if (v.readyState >= 2 && v.videoWidth) { faceMark("pic"); return true; } await new Promise((r) => setTimeout(r, 40)); }
  return false;
}
// сколько мс картинка стоит на месте: у живой камеры кадры всегда чуть разные, у заставки (телефон не подключён, шторка) — одинаковые
export function camStill() {
  const c = document.createElement("canvas"); c.width = 160; c.height = 120;
  const g = c.getContext("2d", { willReadFrequently: true }); let old = null, since = Date.now();
  return (v) => {
    g.drawImage(v, (v.videoWidth - 160) / 2, (v.videoHeight - 120) / 2, 160, 120, 0, 0, 160, 120);
    const d = g.getImageData(0, 0, 160, 120).data; let moved = !old;
    if (old) for (let i = 0; i < d.length; i++) if (Math.abs(d[i] - old[i]) > 2) { moved = true; break; }
    if (moved) { old = d; since = Date.now(); }
    return Date.now() - since;
  };
}
