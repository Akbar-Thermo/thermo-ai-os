// Sentry — ловит ошибки программы у всех пользователей (компьютер, телефон) и присылает их в sentry.io
// (организация thermo-engineeringuz, проект thermo-ai-os). Работает только на опубликованном сайте, не при `npm run dev`.
// Данные клиентов не отправляются: в записях сессии (replay) весь текст и поля ввода скрыты звёздочками.
import * as Sentry from "@sentry/react";
import { TEST } from "./testmode.js";

const DSN = "https://e86c797af974cdfa3f47a1bdd73a3cc4@o4512599039213568.ingest.us.sentry.io/4512599049109504";

// шум, который не является ошибкой программы (браузер, расширения, обрыв сети на телефоне)
const NOISE = [
  /ResizeObserver loop/i,
  /^Script error\.?$/i,
  /Non-Error promise rejection captured/i,
  /chrome-extension:|moz-extension:|safari-extension:/i,
];

Sentry.init({
  dsn: DSN,
  enabled: import.meta.env.PROD,
  environment: TEST ? "sinov" : "production",
  release: typeof __RELEASE__ !== "undefined" ? __RELEASE__ : undefined,
  sendDefaultPii: false,
  integrations: [
    Sentry.browserTracingIntegration(),
    Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
  ],
  enableLogs: true,
  tracesSampleRate: 0.2,
  // заголовки трассировки — только на свой сайт (api/*), не в Supabase и не в Telegram
  tracePropagationTargets: [/^\/(?!\/)/],
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 1.0,
  beforeSend(event, hint) {
    const msg = (hint && hint.originalException && hint.originalException.message) || (event.message || "");
    if (NOISE.some((r) => r.test(msg))) return null;
    return event;
  },
});

// запись сессии (replay) — догружается после открытия программы, чтобы не замедлять первый показ на телефоне;
// сохраняется только когда случилась ошибка (последние секунды до неё), весь текст скрыт
if (import.meta.env.PROD) {
  const later = () => Sentry.lazyLoadIntegration("replayIntegration")
    .then((replay) => Sentry.addIntegration(replay({ maskAllText: true, maskAllInputs: true, blockAllMedia: true })))
    .catch(() => {});
  if (document.readyState === "complete") setTimeout(later, 3000);
  else window.addEventListener("load", () => setTimeout(later, 3000), { once: true });
}

// кто вошёл в программу (только логин и роль сотрудника — без паролей и данных клиентов)
export function setSentryUser(u) {
  try {
    Sentry.setUser(u ? { id: String(u.id ?? u.username ?? ""), username: u.username || u.name || undefined } : null);
    Sentry.setTag("role", u ? u.role || "-" : "-");
  } catch (e) {}
}

window.__teSentryUser = setSentryUser; // вызывается из App.jsx

export { Sentry };
