// Распознавание лица — считает в отдельном потоке (face.worker.js), чтобы анимация не дёргалась; старый браузер — здесь же, в основном.
// Где лицо и где глаза — face-api (public/face/v1); кто это — SFace (OpenCV Zoo, Apache 2.0, public/face/v2, сделано scripts/face/sface_to_web.py):
// прежняя сеть face-api путала похожих людей (29.12.2026).
// Все картинки для сетей — одного и того же размера (224, 112, 112): иначе видеокарта телефона заново готовит программы на каждый кадр.
const DET = 224, T5 = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const inWorker = typeof document === "undefined";
const canvas = (w, h) => { if (inWorker) return new OffscreenCanvas(w, h); const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
let F, tf, net, C = {};
const ctx = (k, w, h) => { if (!C[k]) { const c = canvas(w, h); C[k] = c.getContext("2d", { willReadFrequently: k !== "det" }); } return C[k]; };

// файлы сети (8 МБ) держим в своём хранилище: обычный кэш телефона может их выбросить, и каждый вход качал бы заново
const BOX = "te-face-v2";
async function sfGet(u) {
  let box = null; try { box = await caches.open(BOX); const r = await box.match("/face/v2/" + u); if (r) return r; } catch (e) {}
  const r = await fetch("/face/v2/" + u); if (!r.ok) throw new Error(u);
  if (box) { try { box.put("/face/v2/" + u, r.clone()).catch(() => {}); } catch (e) {} }
  return r;
}
const sfFiles = () => Promise.all([sfGet("sface.json").then((r) => r.json()), sfGet("sface.bin").then((r) => r.arrayBuffer())]);
async function sfLoad(files) {
  const [L, buf] = await files;
  return tf.tidy(() => L.map((l) => {
    const ch = l.t === "d" ? l.shape[2] : l.shape[l.shape.length - 1], v = (o) => tf.keep(tf.tensor1d(new Float32Array(buf.slice(o, o + ch * 4))));
    const x = { t: l.t, s: l.s, p: l.p, b: v(l.b) };
    if (l.t === "n") x.k = v(l.q);
    else { // веса int8 → обычные числа, у каждого выходного канала свой масштаб
      const q = new Int8Array(buf, l.w, l.shape.reduce((a, b) => a * b, 1)), k = new Float32Array(buf.slice(l.q, l.q + ch * 4)), w = new Float32Array(q.length);
      for (let i = 0; i < w.length; i++) w[i] = q[i] * k[i % ch];
      x.w = tf.keep(tf.tensor(w, l.shape));
    }
    if (l.a != null) x.a = v(l.a);
    return x;
  }));
}
// слепок: лицо и его зеркальная копия вместе, длина вектора = 1
const sfNet = (c, fast) => tf.tidy(() => {
  const im = tf.browser.fromPixels(c).toFloat().sub(127.5).mul(0.0078125);
  let x = fast ? im.expandDims(0) : tf.stack([im, tf.reverse(im, 1)]);
  for (const l of net) {
    x = l.t === "c" ? tf.conv2d(x, l.w, l.s, l.p) : l.t === "d" ? tf.depthwiseConv2d(x, l.w, l.s, l.p) : l.t === "f" ? tf.matMul(x.reshape([fast ? 1 : 2, -1]), l.w) : x.mul(l.k);
    x = x.add(l.b); if (l.a) x = tf.prelu(x, l.a);
  }
  x = tf.sum(x.div(tf.norm(x, 2, 1, true)), 0);
  return x.div(tf.norm(x));
});
const detOpt = () => new F.TinyFaceDetectorOptions({ inputSize: DET, scoreThreshold: 0.5 });
async function faces(c) { const t = tf.tidy(() => tf.browser.fromPixels(c).toFloat()); try { return await F.nets.tinyFaceDetector.locateFaces(t, detOpt()); } finally { t.dispose(); } }
async function marks(c) { const t = tf.tidy(() => tf.browser.fromPixels(c).toFloat()); try { return await F.nets.faceLandmark68Net.detectLandmarks(t); } finally { t.dispose(); } }
async function embed(c, fast) { const o = sfNet(c, fast); try { return Array.from(await o.data()); } finally { o.dispose(); } }

let READY = null;
export const load = () => READY || (READY = (async () => {
  const t0 = performance.now(), T = {}, mark = (k) => { T[k] = Math.round(performance.now() - t0); };
  const files = sfFiles(); files.then(() => mark("bin"), () => {}); // качаем сразу, не дожидаясь библиотеки
  F = await import("@vladmandic/face-api"); tf = F.tf; mark("js");
  if (inWorker) {
    const none = class {};
    F.env.setEnv({ Canvas: OffscreenCanvas, CanvasRenderingContext2D: OffscreenCanvasRenderingContext2D, Image: none, ImageData, Video: none, createCanvasElement: () => new OffscreenCanvas(1, 1), createImageElement: () => new none(), createVideoElement: () => new none(), fetch: (...a) => fetch(...a), readFile: () => { throw new Error("fs"); } });
  }
  // считаем на процессоре (WASM): видеокарта телефона каждый раз готовится 8–15 секунд (замерено 29.12.2026), процессор — сразу
  tf.setWasmPaths("/face/wasm/");
  if (!(await tf.setBackend("wasm").catch(() => false))) await tf.setBackend("webgl");
  await tf.ready(); mark("wasm");
  [net] = await Promise.all([sfLoad(files), F.nets.tinyFaceDetector.loadFromUri("/face/v1"), F.nets.faceLandmark68Net.loadFromUri("/face/v1")]);
  mark("nets");
  // прогрев, пока человек только открывает камеру: первый проход всегда вдвое дольше
  const a = ctx("det", DET, DET), b = ctx("lm", 112, 112), c = ctx("al", 112, 112);
  for (const g of [a, b, c]) { g.fillStyle = "#777"; g.fillRect(0, 0, g.canvas.width, g.canvas.height); }
  if (tf.getBackend() === "webgl") { // все программы видеокарты собираются разом, а не по одной — на телефоне заметно быстрее
    const be = tf.backend(), kill = [];
    try {
      tf.env().set("ENGINE_COMPILE_ONLY", true);
      const px = (k) => { const t = tf.tidy(() => tf.browser.fromPixels(k).toFloat()); kill.push(t); return t; };
      kill.push(await F.nets.tinyFaceDetector.forward(px(a.canvas), DET), await F.nets.faceLandmark68Net.forward(px(b.canvas)), sfNet(c.canvas));
      await be.checkCompileCompletionAsync(); be.getUniformLocations();
    } catch (e) { console.warn("face warm", e); }
    finally { tf.env().set("ENGINE_COMPILE_ONLY", false); kill.forEach((t) => { try { t.dispose(); } catch (e) {} }); }
  }
  await faces(a.canvas); await marks(b.canvas); await embed(c.canvas, true);
  mark("warm"); T.be = tf.getBackend();
  return T;
})().catch((e) => { READY = null; throw e; }));

// один кадр (картинка, W×H): { desc } — годится, { hint, dark } — что не так
// fast — вход: без зеркальной копии, вдвое быстрее (узнаёт почти так же: 95,2 % против 95,4 %); запись лица — с копией
export async function shot(src, W, H, fast) {
  await load();
  const k = DET / Math.max(W, H), dx = (DET - W * k) / 2, dy = (DET - H * k) / 2, g = ctx("det", DET, DET);
  g.fillStyle = "#000"; g.fillRect(0, 0, DET, DET); g.drawImage(src, dx, dy, W * k, H * k);
  const l = (await faces(g.canvas)).map((d) => ({ x: (d.box.x - dx) / k, y: (d.box.y - dy) / k, w: d.box.width / k, h: d.box.height / k })).sort((a, b) => b.w - a.w);
  if (!l.length) {
    const q = ctx("li", 32, 24); q.drawImage(src, 0, 0, 32, 24); const d = q.getImageData(0, 0, 32, 24).data; let s = 0;
    for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3;
    return { hint: s / (d.length / 4) < 45 ? "Слишком темно" : "Посмотрите в камеру", none: true };
  }
  if (l[1] && l[1].w > l[0].w * 0.6) return { hint: "В кадре должен быть один человек" };
  const f = l[0];
  if (f.w < W * 0.17) return { hint: "Подвиньтесь ближе" };
  // глаза, нос, рот: лицо вписано в 112×112
  const x0 = Math.max(0, Math.floor(f.x)), y0 = Math.max(0, Math.floor(f.y)), fw = Math.min(W - x0, Math.floor(f.w)), fh = Math.min(H - y0, Math.floor(f.h)), z = 112 / Math.max(fw, fh), ox = (112 - fw * z) / 2, oy = (112 - fh * z) / 2;
  const m = ctx("lm", 112, 112); m.fillStyle = "#000"; m.fillRect(0, 0, 112, 112); m.drawImage(src, x0, y0, fw, fh, ox, oy, fw * z, fh * z);
  const p = (await marks(m.canvas)).positions.map((q) => [(q.x - ox) / z + x0, (q.y - oy) / z + y0]);
  const mid = (a, b) => { let x = 0, y = 0; for (let i = a; i <= b; i++) { x += p[i][0]; y += p[i][1]; } return [x / (b - a + 1), y / (b - a + 1)]; };
  const P = [mid(36, 41), mid(42, 47), p[30], p[48], p[54]], eye = Math.hypot(P[0][0] - P[1][0], P[0][1] - P[1][1]);
  if (Math.abs(P[2][0] - (P[0][0] + P[1][0]) / 2) > eye * 0.33) return { hint: "Смотрите прямо" };
  // поворот, масштаб и сдвиг так, чтобы глаза, нос и углы рта встали на места, к которым сеть приучена
  const av = (q, i) => q.reduce((a, b) => a + b[i], 0) / 5, ax = av(P, 0), ay = av(P, 1), bx = av(T5, 0), by = av(T5, 1);
  let s = 0, r = 0, d = 0;
  for (let i = 0; i < 5; i++) { const x = P[i][0] - ax, y = P[i][1] - ay, u = T5[i][0] - bx, v = T5[i][1] - by; s += x * u + y * v; r += x * v - y * u; d += x * x + y * y; }
  s /= d; r /= d;
  const a = ctx("al", 112, 112); a.setTransform(1, 0, 0, 1, 0, 0); a.clearRect(0, 0, 112, 112); a.imageSmoothingQuality = "high";
  a.setTransform(s, r, -r, s, bx - s * ax + r * ay, by - r * ax - s * ay); a.drawImage(src, 0, 0); a.setTransform(1, 0, 0, 1, 0, 0);
  const desc = await embed(a.canvas, fast);
  return desc.every(Number.isFinite) ? { desc } : { hint: "Посмотрите в камеру" };
}
