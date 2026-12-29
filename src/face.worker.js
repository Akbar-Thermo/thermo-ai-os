import { load, shot } from "./face-core.js";
self.onmessage = async (e) => {
  const { id, img, fast } = e.data;
  try { const r = img ? await shot(img, img.width, img.height, fast) : await load(); self.postMessage({ id, r }); }
  catch (x) { self.postMessage({ id, e: String((x && x.message) || x) }); }
  finally { if (img) img.close(); }
};
