import "./testmode.js"; // sinov rejimi (?sinov=1) — до всего остального
import { Sentry } from "./sentry.js"; // ловит ошибки — сразу после testmode, до программы
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { faceEarly } from "./face.js";

faceEarly(); // нет входа на устройстве — камера и распознавание готовятся, пока открывается программа

// если программа «упала» — вместо пустого белого экрана понятное окно и кнопка «Обновить»
function Crash() {
  // убрать чёрную заставку загрузки, если программа упала ещё до первого показа
  React.useEffect(() => { try { document.getElementById("boot")?.remove(); document.documentElement.classList.remove("booting"); } catch (e) {} }, []);
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#f2f2f7", fontFamily: "-apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif", padding: 24 }}>
      <div style={{ background: "#fff", borderRadius: 14, padding: "28px 26px", maxWidth: 380, textAlign: "center", boxShadow: "0 4px 24px rgba(0,0,0,.08)" }}>
        <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Произошла ошибка</div>
        <div style={{ fontSize: 14, color: "#6e6e73", marginBottom: 20 }}>Ошибка уже отправлена разработчику. Обновите страницу.</div>
        <button onClick={() => location.reload()} style={{ background: "#007aff", color: "#fff", border: 0, borderRadius: 8, padding: "10px 22px", fontSize: 15, fontWeight: 600, cursor: "pointer" }}>Обновить</button>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(
  <Sentry.ErrorBoundary fallback={<Crash />}>
    <App />
  </Sentry.ErrorBoundary>
);
