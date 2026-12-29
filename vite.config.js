import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// Sentry: версия = коммит на Vercel; карты исходников (sourcemap) — чтобы в ошибках были понятные строки кода
// (код и так открыт в публичном репозитории, карты ничего нового не раскрывают)
const release = process.env.VERCEL_GIT_COMMIT_SHA ? "thermo-ai-os@" + process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 12) : "";
export default defineConfig({
  plugins: [react()],
  define: { __RELEASE__: JSON.stringify(release || undefined) },
  worker: { format: "es" }, // распознавание лица (src/face.worker.js)
  build: { sourcemap: true },
});
