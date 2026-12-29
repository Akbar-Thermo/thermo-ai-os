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
  password: "Устройство новое, а Telegram к вашему аккаунту не подключён. Войдите один раз с паролем — дальше хватит лица", taken: "Это лицо уже записано в другом аккаунте. Сначала удалите его там",
  many: "Слишком много запросов с новых устройств — войдите с паролем или попробуйте через час", locked: "Слишком много попыток — подождите 15 минут или войдите с паролем",
  denied: "Вход запрещён в Telegram", expired: "Время ответа вышло — попробуйте ещё раз", server: "Нет связи с базой данных — попробуйте ещё раз", bad: "Не получилось — попробуйте ещё раз",
};
export class FaceError extends Error { constructor(code) { super(ERR[code] || ERR.bad); this.code = code; } }
export async function faceCall(act, body = {}) {
  let r, j;
  try {
    const t = getSession(), open = act === "login" || act === "check";
    r = await fetch(URL0, { method: "POST", headers: { "content-type": "application/json", ...(t && !open ? { "x-te-session": t } : {}) }, body: JSON.stringify({ act, dev: devKey(), device: devName(), ...body }) });
    j = await r.json();
  } catch (e) { throw new FaceError("server"); }
  if (!j || j.error || !r.ok) throw new FaceError((j && j.error) || "server");
  return j;
}

// ---- камера и распознавание (библиотека и модели ~11 МБ — только когда понадобились).
// Где лицо и где глаза — face-api; кто это — SFace (OpenCV Zoo, Apache 2.0, public/face/v2, сделано scripts/face/sface_to_web.py):
// прежняя сеть face-api путала похожих людей (29.12.2026) ----
async function sfLoad(tf) {
  const get = async (u) => { const r = await fetch("/face/v2/" + u); if (!r.ok) throw new Error(u); return r; };
  const [L, buf] = await Promise.all([get("sface.json").then((r) => r.json()), get("sface.bin").then((r) => r.arrayBuffer())]);
  return tf.tidy(() => L.map((l) => {
    const ch = l.t === "d" ? l.shape[2] : l.shape[l.shape.length - 1], v = (o) => tf.keep(tf.tensor1d(new Float32Array(buf.slice(o, o + ch * 4))));
    const x = { t: l.t, s: l.s, p: l.p, b: v(l.b) };
    if (l.t === "n") x.k = v(l.q);
    else {
      const w = tf.tensor(Float32Array.from(new Int8Array(buf, l.w, l.shape.reduce((a, b) => a * b, 1))), l.shape), q = tf.tensor1d(new Float32Array(buf.slice(l.q, l.q + ch * 4)));
      x.w = tf.keep(w.mul(l.t === "d" ? q.reshape([1, 1, ch, 1]) : q));
    }
    if (l.a != null) x.a = v(l.a);
    return x;
  }));
}
// лицо 112×112: поворот, масштаб и сдвиг так, чтобы глаза, нос и углы рта встали на места, к которым сеть приучена
const T5 = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
let AL = null;
function align(src, P) {
  const m = (p, i) => p.reduce((a, q) => a + q[i], 0) / 5, ax = m(P, 0), ay = m(P, 1), bx = m(T5, 0), by = m(T5, 1);
  let s = 0, r = 0, d = 0;
  for (let i = 0; i < 5; i++) { const x = P[i][0] - ax, y = P[i][1] - ay, u = T5[i][0] - bx, v = T5[i][1] - by; s += x * u + y * v; r += x * v - y * u; d += x * x + y * y; }
  s /= d; r /= d;
  if (!AL) { AL = document.createElement("canvas"); AL.width = AL.height = 112; }
  const g = AL.getContext("2d", { willReadFrequently: true }); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, 112, 112); g.imageSmoothingQuality = "high";
  g.setTransform(s, r, -r, s, bx - s * ax + r * ay, by - r * ax - s * ay); g.drawImage(src, 0, 0);
  return AL;
}
// слепок: лицо и его зеркальная копия вместе, длина вектора = 1
async function sfRun(tf, net, canvas) {
  const out = tf.tidy(() => {
    const im = tf.browser.fromPixels(canvas).toFloat().sub(127.5).mul(0.0078125);
    let x = tf.stack([im, tf.reverse(im, 1)]);
    for (const l of net) {
      x = l.t === "c" ? tf.conv2d(x, l.w, l.s, l.p) : l.t === "d" ? tf.depthwiseConv2d(x, l.w, l.s, l.p) : l.t === "f" ? tf.matMul(x.reshape([2, -1]), l.w) : x.mul(l.k);
      x = x.add(l.b); if (l.a) x = tf.prelu(x, l.a);
    }
    x = tf.sum(x.div(tf.norm(x, 2, 1, true)), 0);
    return x.div(tf.norm(x));
  });
  try { return Array.from(await out.data()); } finally { out.dispose(); }
}
let LIB = null;
export const faceLib = () => LIB || (LIB = (async () => {
  const F = await import("@vladmandic/face-api");
  await F.tf.ready();
  const [net] = await Promise.all([sfLoad(F.tf), F.nets.tinyFaceDetector.loadFromUri("/face/v1"), F.nets.faceLandmark68Net.loadFromUri("/face/v1")]);
  return { ...F, net };
})().catch((e) => { LIB = null; throw e; }));
// Камера «не своя»: телефон через «Связь с Windows» (Windows Virtual Camera), OBS и т.п. — берём последней
const VIRT = /virtual|виртуальн|phone|телефон|droidcam|iriun|ivcam|epoccam|manycam|\bobs\b/i, CAM = "te:face-cam";
export const touchDev = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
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
export async function camOpen(id) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("Браузер не даёт доступ к камере — войдите с паролем");
  const size = { width: { ideal: 640 }, height: { ideal: 480 } };
  try { return await navigator.mediaDevices.getUserMedia({ audio: false, video: id ? { deviceId: { exact: id }, ...size } : { facingMode: "user", ...size } }); }
  catch (e) {
    throw new Error(e.name === "NotAllowedError" ? "Камера запрещена. Разрешите её для этого сайта: значок слева от адреса → «Камера» → «Разрешить»" : e.name === "NotFoundError" || e.name === "OverconstrainedError" ? "На этом устройстве нет камеры — войдите с паролем"
      : e.name === "NotReadableError" ? "Камера занята другой программой — закройте её и попробуйте ещё раз" : "Камера не включилась — войдите с паролем");
  }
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
const cv = typeof document !== "undefined" ? document.createElement("canvas") : null;
function light(video) { // средняя яркость кадра 0–255
  cv.width = 32; cv.height = 24; const c = cv.getContext("2d", { willReadFrequently: true }); c.drawImage(video, 0, 0, 32, 24);
  const d = c.getImageData(0, 0, 32, 24).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3; return s / (d.length / 4);
}
// один кадр: { desc } — годится, { hint } — что не так
export async function faceShot(F, video) {
  const opt = new F.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
  const l = await F.detectAllFaces(video, opt);
  if (!l.length) return { hint: light(video) < 45 ? "Слишком темно" : "Посмотрите в камеру" };
  const big = l.slice().sort((a, b) => b.box.width - a.box.width);
  if (big[1] && big[1].box.width > big[0].box.width * 0.6) return { hint: "В кадре должен быть один человек" };
  if (big[0].box.width < video.videoWidth * 0.17) return { hint: "Подвиньтесь ближе" };
  const r = await F.detectSingleFace(video, opt).withFaceLandmarks();
  if (!r) return { hint: "Посмотрите в камеру" };
  const c = (p) => p.reduce((a, q) => ({ x: a.x + q.x / p.length, y: a.y + q.y / p.length }), { x: 0, y: 0 });
  const a = c(r.landmarks.getLeftEye()), b = c(r.landmarks.getRightEye()), n = r.landmarks.getNose()[3], eye = Math.hypot(a.x - b.x, a.y - b.y);
  if (Math.abs(n.x - (a.x + b.x) / 2) > eye * 0.33) return { hint: "Смотрите прямо" };
  const m = r.landmarks.getMouth(), pt = (p) => [p.x, p.y];
  const d = await sfRun(F.tf, F.net, align(video, [pt(a), pt(b), pt(n), pt(m[0]), pt(m[6])]));
  return d.every(Number.isFinite) ? { desc: d } : { hint: "Посмотрите в камеру" };
}
