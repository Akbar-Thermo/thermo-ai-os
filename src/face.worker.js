import { load, shot } from "./face-core.js";
self.onmessage = async (e) => {
  const { id, img } = e.data;
  try { const r = img ? await shot(img, img.width, img.height) : await load(); self.postMessage({ id, r }); }
  catch (x) { self.postMessage({ id, e: String((x && x.message) || x) }); }
  finally { if (img) img.close(); }
};
