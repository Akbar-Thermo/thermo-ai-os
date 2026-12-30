// Telegram-бот Thermo: в разрешённой группе находит расходы/приходы в сообщениях («taksi 50 000», «prixod 500$ …»),
// спрашивает кнопками и после «✅» вносит в программу (Финансы → расход/приход компании); считает кассу так же,
// как программа (тот же код — core.mjs), и отвечает на команды: /kassa /bugun /qarz /postavshik /obyekt /yordam.
// Группы разрешает руководитель в программе (Аккаунты → Telegram-бот); бот сам записывает группы, куда его добавили.
import * as C from "./core.mjs";
import { createHash } from "node:crypto";
import { VOICES, DEF_VOICE } from "./voice.mjs";
import * as A from "../../src/att.mjs";
import * as OS from "../../src/ordsheet.mjs";

export const CFG_MODE = "te_tg";        // разрешённые группы — меняет руководитель (lines.allowed = [{ id, title }])
export const PEND_MODE = "te_tgpend";   // группы, куда добавили бота, — пишет бот (lines.groups = [{ id, title, at }])
export const LINK_MODE = "te_tglink";   // одноразовые ссылки «Telegram ulash» (программа): lines = { user_id, hash, exp }
export const USERS_MODE = "te_tgusers"; // кто чей: lines.links = { <telegram id>: { user_id, tg, at } } (пишет бот)
export const REMIND_MODE = "te_tgremind"; // напоминания «/eslat»: lines = { tg, user_id, at, text } (пишет бот)
export const RATE_MODE = "te_rate";       // курс для бота «/kurs 12 650»: lines = { rate, at, by }
export const LOG_MODE = "te_tg";        // скрытая запись журнала: entity «tg:<группа>:<сообщение>», detail — id операции
export const MEM_MODE = "te_tgmem";     // память диалога с ИИ (зашифрована ключом бота): lines = { tg, user_id, at, enc, voice }
export const AIU_MODE = "te_tgai";      // расход ИИ за месяц: lines = { month, usd, claude, speech, calls, sec, chars, users, prev }
export const QUEUE_MODE = "te_tgq";     // сообщения группы с суммой (для «что не внесено»): lines = { chat, msg, date, from, text }
export const ACT_MODE = "te_tgact";
export const SMETA_BOT = "@thermo_smeta_bot"; // смета — только в отдельном боте
// бот поставщиков: группы ↔ поставщики и группа расходов (руководитель), группы бота, что уже предложено/отправлено, заказы, накладные
export const ZK_CFG = "te_zk", ZK_PEND = "te_zkpend", ZK_ST = "te_zkst", ZK_ORD = "te_zkord", ZK_INV = "te_zkinv";
export const ZK_TASK = "te_zktask"; // задание доставщику: забрать у поставщиков → отвезти клиенту
export const MATCH_MODE = "te_tgmatch";  // память смет: «как написали» → какой товар взяли: lines.m = { ключ: [product_id, раз, дата] }
export const RULES_MODE = "te_tgrules";  // правила «что у кого брать»: lines.rules = [{ id, q, sup, by, at }]
// ключ памяти: слова названия без порядка, латиница/кириллица одинаково («Труба PPR 20» = «ppr truba 20»)
export const mkey = (s) => [...new Set(low(C.translit(String(s || ""))).replace(/[^\p{L}\p{N}/.]+/gu, " ").split(" ").filter(Boolean))].sort().join(" ");     // действие, предложенное ботом, ждёт «✅»: lines = { tg, user_id, kind, data, exp }
// похожесть названий товара (накладная ↔ программа): слова без учёта окончаний и порядка, размеры — строго.
// «Кран шаровой с электроприводом Stahlmann 3/4F 12B» ≈ «Электропривод с шаровым краном Stahlmann 3/4»; «Кран 1/2» ≠ «Кран 3/4»
const NS_WORDS = new Map(); // кэш разбора названий (накладная сравнивается с тысячами товаров объектов)
export function nameSim(a, b) {
  const words = (s) => {
    const k = String(s || ""); let r = NS_WORDS.get(k);
    if (!r) { r = [...new Set(mkey(k).split(" ").map((w) => (/\d/.test(w) ? w.replace(/[^\d/.,x×]+/g, "") : w)).filter((w) => w.length > 1 || /\d/.test(w)))]; if (NS_WORDS.size > 20000) NS_WORDS.clear(); NS_WORDS.set(k, r); }
    return r;
  };
  const A = words(a), B = words(b);
  if (!A.length || !B.length) return 0;
  const same = (x, y) => {
    if (x === y) return true;
    if (/\d/.test(x) || /\d/.test(y)) return false; // размеры и числа — только точно
    const s = x.length <= y.length ? x : y, l = s === x ? y : x;
    if (s.length >= 4 && l.startsWith(s)) return true; // кран ↔ краном, электропривод ↔ электроприводом
    let k = 0; while (k < s.length && x[k] === y[k]) k++;
    return k >= 6 || (k >= 5 && s.length <= 7); // шаровой ↔ шаровым
  };
  const w = (x) => (/\d/.test(x) ? 0.5 : 1); // размер весит вполовину слова: совпали только бренд и размер — ещё не тот же товар
  const W = (L) => L.reduce((a, x) => a + w(x), 0);
  const m = A.filter((x) => B.some((y) => same(x, y))).reduce((a, x) => a + w(x), 0);
  const dice = (2 * m) / (W(A) + W(B)), cover = m / Math.min(W(A), W(B));
  let sc = Math.max(dice, cover * 0.85);
  if (m < 2 && Math.min(A.length, B.length) >= 2) sc *= 0.7; // совпало одно слово из нескольких («Кронштейн радиатора» ≠ «Радиатор 500/10»)
  const dA = A.filter((w) => /\d/.test(w)), dB = B.filter((w) => /\d/.test(w));
  if (dA.length && dB.length && !dA.some((x) => dB.includes(x))) sc = Math.min(sc, 0.3); // размеры разные — это другой товар
  return sc;
}

// ---------- дата и числа ----------
export const tzDate = (d = new Date()) => d.toLocaleDateString("sv-SE", { timeZone: "Asia/Tashkent" });
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const dt = (iso) => (iso ? iso.slice(8, 10) + "." + iso.slice(5, 7) + "." + iso.slice(0, 4) : "");
const sum = (n) => C.fmtDot(Math.round(n)) + " сум";
const usd = (n) => C.fmtDot(C.round2(n)) + " $";
const low = (s) => String(s || "").toLowerCase().replace(/ё/g, "е").replace(/[ʻʼ‘’`´]/g, "'");

// «120 000», «120.000», «1,250.50», «12.5», «1.200.000,5» → число
export function toNum(s) {
  const t = String(s).replace(/[\s  ]/g, "");
  const last = Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
  if (last < 0) return Number(t);
  const tail = t.slice(last + 1), head = t.slice(0, last).replace(/[.,]/g, "");
  if (tail.length === 3) return Number(head + tail); // разделитель тысяч
  return Number(head + "." + tail);
}
const CUR_RE = "(\\$|usd|у\\.?\\s?е\\.?|dollar|доллар|долл|sum|so'?m|сум|сўм|som)";
const MUL_RE = "(k|к|ming|минг|тыс\\.?|тысяч|mln|млн|million|миллион)";
const QTY_RE = /^\s*(ta|та|шт|dona|дона|kg|кг|metr|метр|м\b|m\b|litr|литр|л\b|x\b|х\b|pcs|pachka|пачка|qop|коп|қоп|kun|кун|soat|соат)/i;
// сумма из сообщения: число (с разделителями тысяч), «k/ming/mln», валюта рядом ($, sum, so'm…)
export function findAmount(text) {
  // ссылки не читаем: «https://promo.click.uz/2HUz/…» — не сумма
  const s = low(text).replace(/(?:https?:\/\/|www\.)\S+|\S+\.(?:uz|com|ru|org|net|me|io)(?:\/\S*)?/g, " ")
    // номер карты «5614 6816 2508 3039» / «5614681600000000» — не сумма (раньше читался как 5,6 квадриллиона сум
    // или как «6 816 сум» из его середины); 16 цифр подряд или четыре группы по 4
    .replace(/(?<!\d)\d{4}(?:[   -]?\d{4}){3}(?!\d)/g, " ");
  // множитель и валюта — только целым словом («karta» — не «k», «summa» — не «sum»)
  const re = new RegExp("(\\$\\s*)?(\\d{1,3}(?:[ \\u00a0\\u202f.,]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d+)?)(?:\\s*" + MUL_RE + "(?![\\p{L}]))?(?:\\s*" + CUR_RE + "(?![\\p{L}]))?", "giu");
  const cands = [];
  let m;
  while ((m = re.exec(s))) {
    const after = s.slice(m.index + m[0].length);
    const before = s.slice(Math.max(0, m.index - 1), m.index);
    if (/[\d\p{L}]/u.test(before) && !m[1]) continue;           // часть слова/кода (например «ppr25»)
    if (!m[3] && !m[4] && /^\p{L}/u.test(after)) continue;      // цифра, слитая с буквами («2huz», «5a»), — не сумма
    if (!m[4] && !m[1] && QTY_RE.test(after)) continue;          // «2 ta», «10 m» — количество
    if (/^\s*[./-]\s*\d/.test(after) && !m[4]) continue;        // дата «28.10.2026» / «28/10»
    if (/^\d{1,2}[.,]\d{2}$/.test(m[2]) && !m[4] && !m[1] && /\b(kurs|курс)\b/.test(s.slice(Math.max(0, m.index - 8), m.index))) continue;
    let v = toNum(m[2]);
    if (!(v > 0)) continue;
    const mul = m[3] ? (/^(mln|млн|million|миллион)/.test(m[3]) ? 1e6 : 1000) : 1;
    v *= mul;
    const prevWord = s.slice(Math.max(0, m.index - 6), m.index);
    if (/(kurs|курс)\s*$/.test(prevWord)) continue;                // «kurs 12 600» — курс, не сумма
    const cur = m[1] || (m[4] && /^(\$|usd|у|dollar|доллар|долл)/.test(m[4])) ? "usd" : m[4] ? "uzs" : null;
    cands.push({ v, cur, marked: !!(m[1] || m[4] || m[3]) });
  }
  if (!cands.length) return null;
  const marked = cands.filter((c) => c.marked);
  const pick = (marked.length ? marked : cands).reduce((a, b) => (b.v > a.v ? b : a));
  const cur = pick.cur || (/\$|usd|dollar|доллар/.test(s) ? "usd" : pick.v >= 1000 ? "uzs" : "usd");
  return amountSane(pick.v, cur) ? { v: pick.v, cur } : null;
}
// сумма, которой в расходах/приходах не бывает (номер телефона, счёта, ИНН…) — не записываем
export const AMOUNT_MAX = { uzs: 10e9, usd: 1e6 };
export const amountSane = (v, cur) => Number(v) > 0 && Number(v) < (cur === "usd" ? AMOUNT_MAX.usd : AMOUNT_MAX.uzs);
export function findRate(text) {
  const m = /(?:kurs|курс)\s*[:=]?\s*(\d[\d\s.,]*)/i.exec(low(text));
  if (!m) return 0;
  const r = toNum(m[1].trim());
  return r > 0 && r < 100 ? Math.round(r * 1000) : r >= 1000 ? r : 0;
}
const has = (s, words) => words.some((w) => (w instanceof RegExp ? w.test(s) : s.includes(w)));
const IN_WORDS = ["prixod", "приход", "kirim", "кирим", "keldi", "келди", "tushdi", "тушди", "tushum", "тушум", "postuplen", "поступлен", "доход", "daromad", "даромад"];
const OUT_WORDS = ["rasxod", "расход", "chiqim", "чиқим", "chiqdi", "чиқди", "xarajat", "харажат", "potratil", "потрат"];
export function guessDir(text) {
  const s = low(text).trim();
  if (/^\+/.test(s)) return "i";
  if (/^[-−]/.test(s)) return "e";
  if (has(s, OUT_WORDS)) return "e";
  return has(s, IN_WORDS) ? "i" : "e";
}
export function guessMethod(text) {
  const s = low(text);
  if (has(s, ["karta", "карта", "card", "plastik", "пластик", "uzcard", "humo", "хумо", "click", "payme", "клик"])) return "card";
  if (has(s, ["perech", "перечис", "bank", "банк", "o'tkazma", "ўтказма", "utkazma", "hisob raqam", "счёт", "счет"])) return "transfer";
  return "cash";
}
// статьи расходов программы (без «Зарплата»: выплата зарплаты вносится в программе — с сотрудником)
export const expCats = () => C.EXPENSE_CATEGORIES.filter((c) => c !== C.SALARY_CAT);
export const incCats = () => C.INCOME_CATEGORIES.slice();
const CAT_WORDS = [
  ["Обед", ["obed", "abed", "обед", "tushlik", "тушлик", "ovqat", "овқат", "kafe", "кафе", "osh ", "плов", "palov", "somsa", "самса", "lavash", "лаваш"]],
  ["Заправка транспорта", ["benzin", "бензин", "zapravka", "заправка", "metan", "метан", "propan", "пропан", "yoqilg", "ёқилғ", "dizel", "дизел", "solyarka", "солярк", "zaryad"]],
  ["Доставка", ["dostavka", "доставк", "taksi", "такси", "taxi", "yetkaz", "етказ", "yuk ", "юк ", "gruz", "груз", "labo", "лабо", "damas", "дамас", "perevoz", "перевоз", "pochta", "почта", "yandex"]],
  ["Аренда", ["arenda", "аренд", "ijara", "ижара"]],
  ["Коммунальные", ["svet", "свет", "elektr", "электр", "kommunal", "коммунал", "gaz pul", "газ пул", "suv pul", "сув пул", "musor", "мусор", "chiqindi"]],
  ["Связь / интернет", ["internet", "интернет", "aloqa", "алоқа", "telefon", "телефон", "paynet", "пейнет", "beeline", "ucell", "uzmobile", "mobiuz", "связь", "sim-kart", "симкарт"]],
  ["Налоги", ["soliq", "солиқ", "nalog", "налог", "nds", "ндс"]],
  ["Реклама", ["reklama", "реклам", "target", "таргет", "smm", "banner", "баннер", "flaer", "флаер"]],
  ["Освежения", ["choy", "чой", "shakar", "шакар", "kofe", "кофе", "coffee", "suv ", "сув ", "voda", "вода", "pechene", "печенье", "konfet", "конфет", "shirinlik"]],
  ["Для showroom", ["showroom", "шоурум", "shourum", "shou-rum", "vitrina", "витрин"]],
  ["Хозрасходы", ["xoz", "хоз", "tozalash", "тозалаш", "moyka", "мойк", "kanstovar", "канц", "qog'oz", "қоғоз", "бумаг", "remont", "ремонт", "lampochka", "лампочк", "salfetka", "салфетк", "sovun", "совун", "perchatka", "перчатк", "skotch", "скотч"]],
];
const INC_WORDS = [
  ["Возврат долга", ["qarz qayt", "қарз қайт", "долг вернул", "возврат долга", "qarzini qayt"]],
  ["Займ", ["zaym", "займ", "qarz old", "қарз олд", "qarzga old", "в долг"]],
  ["Инвестиция / вложение", ["invest", "инвест", "вложен", "sarmoya", "сармоя"]],
  ["Аренда (доход)", ["ijara haqi", "аренда от", "ijaraga berdik"]],
  ["Продажа имущества", ["sotdik", "сотдик", "продали", "продажа"]],
];
export function guessCat(text, dir) {
  const s = low(text) + " ";
  const list = dir === "i" ? INC_WORDS : CAT_WORDS;
  const hit = list.find(([, w]) => has(s, w));
  const cats = dir === "i" ? incCats() : expCats();
  const name = hit ? hit[0] : "Прочее";
  const i = cats.indexOf(name);
  return i >= 0 ? i : cats.length - 1;
}
// в сообщении кроме суммы должно быть слово (за что / приход): «50000» или «50 000 сум» — не спрашиваем
const AMOUNT_WORDS = /(?<![\p{L}])(sum|so'?m|сум|сўм|som|usd|dollar|доллар|долл|у\.?е|k|к|ming|минг|тыс|тысяч|mln|млн|million|миллион)(?![\p{L}])/giu;
// сумма явно есть: валюта / «ming», «mln» / число от 1000 — «2 ta truba 50» не считается
export function moneyLike(text) {
  const p = parseMoney(text); if (!p) return null;
  return /\$/.test(text) || new RegExp(AMOUNT_WORDS.source, "iu").test(low(text)) || p.v >= 1000 ? p : null;
}
export const hasWords = (text) => /\p{L}{2,}/u.test(low(text).replace(AMOUNT_WORDS, " "));
export function parseMoney(text) {
  if (!hasWords(text)) return null;
  const a = findAmount(text);
  if (!a) return null;
  const dir = guessDir(text);
  return { v: a.v, cur: a.cur, dir, method: guessMethod(text), cat: guessCat(text, dir), rate: findRate(text) };
}

// ---------- команды ----------
const CMDS = {
  kassa: ["kassa", "касса", "kassani", "кассани"],
  bugun: ["bugun", "бугун", "сегодня", "today", "kun", "кун"],
  qarz: ["qarz", "қарз", "карз", "долг", "долги", "qarzlar", "қарзлар", "qarzdorlar"],
  postavshik: ["postavshik", "поставщик", "postavshiklar", "поставщики", "taminotchi", "ta'minotchi"],
  obyekt: ["obyekt", "объект", "obekt", "object", "obyektlar", "объекты"],
  narx: ["narx", "нарх", "цена", "narxi", "price"],
  sklad: ["sklad", "склад", "ombor", "омбор"],
  dostavka: ["dostavka", "доставка", "yetkazish", "етказиш"],
  eslat: ["eslat", "eslatma", "эслат", "напомни", "remind"],
  q: ["q", "qidir", "qidiruv", "поиск", "search", "izla"],
  hafta: ["hafta", "ҳафта", "хафта", "неделя", "week"],
  oy: ["oy", "ой", "месяц", "month"],
  kurs: ["kurs", "курс", "rate"],
  smeta: ["smeta", "смета", "estimate"],
  nakladnoy: ["nakladnoy", "nakladnaya", "накладная", "накладной", "nakladnoi"],
  yangi: ["yangi", "янги", "new", "reset", "новый"],
  ovoz: ["ovoz", "овоз", "voice", "голос"],
  qoida: ["qoidalar", "qoida", "rules", "правила"],
  eslab: ["eslab", "eslabqol", "запомни"],
  tekshir: ["tekshir", "текшир", "tekshirish", "kiritilmagan", "сверка", "проверка"],
  yordam: ["yordam", "ёрдам", "help", "помощь", "start", "buyruqlar"],
  id: ["id"],
};
export function parseCommand(text) {
  const s = String(text || "").trim();
  const m = /^\/([a-zа-яё_]+)(?:@\S+)?\s*(.*)$/is.exec(s);
  if (m) {
    const name = Object.keys(CMDS).find((k) => k === low(m[1]) || CMDS[k].includes(low(m[1])));
    return name ? { name, arg: m[2].trim() } : null;
  }
  const w = low(s).split(/\s+/);
  const name = Object.keys(CMDS).find((k) => k !== "id" && CMDS[k].includes(w[0].replace(/[?!.:,]+$/, "")));
  if (!name) return null;
  const arg = s.split(/\s+/).slice(1).join(" ").trim();
  // «qarz 500$ oldik» — это приход, а не вопрос
  if (name !== "kassa" && name !== "bugun") { const a = findAmount(arg); if (a && (a.v >= 1000 || a.cur)) return null; }
  return { name, arg };
}
export function parseDay(arg, today) {
  const s = low(arg).trim();
  if (!s || has(s, ["bugun", "бугун", "сегодня"])) return today;
  if (has(s, ["kecha", "кеча", "вчера"])) return addDays(today, -1);
  let m = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return m[1] + "-" + m[2] + "-" + m[3];
  m = /(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/.exec(s);
  if (m) { const y = m[3] ? (m[3].length === 2 ? "20" + m[3] : m[3]) : today.slice(0, 4); return y + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0"); }
  return today;
}
const words = (q) => low(q).split(/\s+/).filter(Boolean);
const hay = (parts) => { const t = low(parts.filter(Boolean).join(" ")); return t + " " + low(C.translit(t)); };
const hitAll = (h, q) => words(q).every((w) => h.includes(w) || h.includes(low(C.translit(w))));

// бот читает только сообщения, которые начинаются с «/»: «/kassa» — команда, «/taksi 50 000» — расход.
// Текст после «/» (и без «@имя_бота»): «/taksi@ThermoBot 50 000» → «taksi 50 000»
export const slashText = (t) => String(t || "").trim().replace(/^\/(\S*?)@\w+bot\b/i, "/$1").replace(/^\/\s*/, "");
export function parseSlash(text) {
  const t = String(text || "").trim();
  if (!t.startsWith("/")) return null;
  const cmd = parseCommand(t);
  const body = slashText(t);
  // «/qarz 500$ oldik», «/obyekt … 1 200 000» — это приход/расход, а не вопрос
  if (cmd && !["kassa", "bugun", "yordam", "id", "narx", "sklad", "dostavka", "eslat", "q", "hafta", "oy", "kurs"].includes(cmd.name)) { const a = findAmount(cmd.arg); if (a && (a.v >= 1000 || a.cur)) { const m = parseMoney(body); if (m) return { money: m }; } }
  if (cmd) return { cmd };
  const money = parseMoney(body);
  return money ? { money } : null;
}
export const HELP = [
  "🤖 <b>Thermo Engineering_bot</b>",
  "",
  "<b>В рабочей группе</b> — расход / приход (сообщение начинается с «/»):",
  "• <code>/taksi 50 000</code> · <code>/obed 120.000 sum</code> · <code>/benzin 200 000 karta</code>",
  "• <code>/prixod 500$ Jamol aka</code> · <code>/+300$ вернул долг</code>",
  "Бот спросит — после <b>✅ Внести</b> запись попадёт в программу (Финансы).",
  "",
  "<b>В личном чате</b> — вопросы (по вашим правам в программе):",
  "• /kassa — касса (<code>/kassa kecha</code> — вчера, <code>/kassa 28.10</code>) · /bugun — приход-расход за сегодня",
  "• /qarz — долги клиентов · /postavshik — долги поставщикам",
  "• /obyekt — объекты: статус, оплаты, материалы, 💳 добавить оплату, 📄 Excel, 📤 сообщение клиенту",
  "• /dostavka — доставки, «✅ Доставлено» · /narx <i>товар</i> — цены · /sklad <i>товар</i> — склад",
  "• /q <i>слово</i> — поиск везде · /hafta, /oy — отчёт за неделю / месяц · /kurs — курс (<code>/kurs 12 650</code>)",
  "• /eslat <code>15:00 текст</code> — напоминание (<code>ertaga 10:00 …</code> — завтра, <code>30 daqiqa …</code> — через 30 мин, <code>05.11 9:00 …</code>)",
  "• /tekshir <code>23.10</code> — расходы/приходы, написанные в группе, но не внесённые в программу → отметить и внести одной кнопкой",
  "  для старых сообщений: Telegram Desktop → группа → ⋮ → Export chat history → JSON → пришлите файл <code>result.json</code> в этот чат",
  "• 📷 Фото накладной или PDF — бот прочитает и добавит в объект или на «Sklad Thermo» (/nakladnoy)",
  "• 📋 Смета — отдельный бот: " + SMETA_BOT,
  "",
  "<b>ИИ</b> — обычным текстом без «/» или 🎙 голосовым сообщением:",
  "• <i>Сколько должна Гульнора?</i> · <i>Почему в этом месяце мало прибыли?</i> · <i>У какого поставщика дешевле труба PPR 20?</i>",
  "• <i>Добавь Акмалю оплату 500$ наличными</i> · <i>Объект Сергели доставлен</i> — бот покажет карточку, пока не нажмёте ✅, ничего не записывается",
  "• <i>Напиши Гульноре сообщение о долге</i> · <i>Напомни завтра в 10 позвонить Акмалю</i>",
  "• если это не вопрос — сохранится заметкой в «Заметки» · /yangi — начать разговор заново · /ovoz — ответы голосом",
].join("\n");

// меню команд (подсказки после «/»): только в личном чате с ботом; в группах меню нет
export const MENU = [
  { command: "kassa", description: "Касса (/kassa kecha — вчера, /kassa 28.10)" },
  { command: "bugun", description: "Приход-расход за сегодня" },
  { command: "qarz", description: "Долги клиентов (/qarz Азиз)" },
  { command: "postavshik", description: "Долги поставщикам" },
  { command: "obyekt", description: "Obyektlar" },
  { command: "narx", description: "Цена товара (/narx кран 32)" },
  { command: "sklad", description: "Есть ли на складе (/sklad труба 25)" },
  { command: "dostavka", description: "Yetkazishlar" },
  { command: "q", description: "Поиск везде (/q Гульнора)" },
  { command: "hafta", description: "Эта неделя: приход-расход" },
  { command: "oy", description: "Этот месяц: приход-расход" },
  { command: "kurs", description: "Курс (/kurs 12 650 — новый)" },
  { command: "eslat", description: "Напоминание (/eslat 15:00 текст)" },
  { command: "tekshir", description: "Невнесённые расходы из группы (/tekshir 23.10)" },
  { command: "nakladnoy", description: "Приход по фото накладной" },
  { command: "yangi", description: "Начать разговор заново" },
  { command: "ovoz", description: "Ответы голосом: вкл / выкл" },
  { command: "yordam", description: "Как пользоваться" },
];
// какой раздел программы нужен для вопроса (как вкладки в программе)
export const NEED = { kassa: "finance", bugun: "finance", hafta: "finance", oy: "finance", kurs: "finance", qarz: "objects", postavshik: "suppliers", obyekt: "objects", narx: "products", sklad: "wh", dostavka: "delivery", smeta: "products", tekshir: "finance", qoida: "products", eslab: "products" };
export const canAsk = (acc, name) => !NEED[name] || !!acc && (acc.base === "boss" || (acc.tabs || []).includes(NEED[name]));
export const isFull = (acc) => !!acc && (acc.base === "boss" || C.PERMS.every((p) => acc.perms && acc.perms[p.id]));
// кнопки с вопросами внизу личного чата — только те, что человеку открыты
export function qkb(acc) {
  const b = ["kassa", "bugun", "qarz", "postavshik", "obyekt", "dostavka", "narx", "sklad", "q"].filter((n) => canAsk(acc, n)).concat("yordam").map((n) => ({ text: "/" + n }));
  const rows = []; for (let i = 0; i < b.length; i += 2) rows.push(b.slice(i, i + 2));
  return { keyboard: rows, resize_keyboard: true, is_persistent: true };
}
export const QKB = qkb({ base: "boss", tabs: [] });
// быстрая заметка: первая строка — заголовок; длинная — начало по целым словам с «…», текст целиком (как в программе)
export function noteSplit(t) {
  const all = String(t || "").trim(); const [first, ...rest] = all.split("\n"); const f = first.trim();
  if (f.length <= 80) return { title: f, text: rest.join("\n").trim() };
  const cut = f.slice(0, 80); const sp = cut.lastIndexOf(" ");
  return { title: (sp > 30 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–-]+$/, "") + "…", text: all };
}
// расписание отчётов (Аккаунты → Telegram-бот): ежедневный — касса и кирим-чиқим; в последний день месяца — долги
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export function repCfg(lines) {
  const r = (lines && lines.report) || {}, d = r.daily || {}, b = r.debts || {}, k = r.risk || {};
  return { daily: { on: d.on !== false, time: HM.test(d.time || "") ? d.time : "21:30", ai: d.ai !== false }, debts: { on: b.on !== false, time: HM.test(b.time || "") ? b.time : "10:00", days: Number(b.days) > 0 ? Number(b.days) : 14 },
    risk: { on: k.on !== false, dow: Number(k.dow) >= 0 && Number(k.dow) <= 6 ? Number(k.dow) : 1, time: HM.test(k.time || "") ? k.time : "09:00" }, to: Array.isArray(r.to) ? r.to.map(String) : null };
}
// ИИ (Аккаунты → Telegram-бот): лимит расходов в месяц ($), голос ответа, когда отвечать голосом
export function aiCfg(lines) {
  const a = (lines && lines.ai) || {}, lim = Number(a.limit);
  return { limit: a.limit == null || a.limit === "" || !(lim >= 0) ? 10 : lim, voice: VOICES[a.voice] ? a.voice : DEF_VOICE, speak: a.speak === "never" ? "never" : "voice" };
}
export const dowOf = (iso) => new Date(iso + "T12:00:00Z").getUTCDay();
export const tzTime = (d = new Date()) => d.toLocaleTimeString("sv-SE", { timeZone: "Asia/Tashkent", hour: "2-digit", minute: "2-digit" });
const mins = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
export const isDue = (hm, t) => mins(hm) >= mins(t) && mins(hm) - mins(t) < 120; // окно 2 часа: опоздавший запуск всё же отправит
export const isMonday = (iso) => new Date(iso + "T12:00:00Z").getUTCDay() === 1;
// «/eslat …»: когда (по Ташкенту) и что напомнить. «15:00 …», «ertaga 10:00 …», «05.11 9:00 …», «30 daqiqa …», «2 soat …»
export function parseRemind(arg, nowD = new Date()) {
  let s = String(arg || "").trim(); if (!s) return null;
  const today = tzDate(nowD);
  const toUtc = (day, hm) => new Date(day + "T" + hm + ":00+05:00");
  let m = /^(\d+)\s*(daqiqa|daq|min|минут[а-я]*|мин)\.?(?:dan(?=\s))?\s*(?:keyin(?=\s))?(?=\s|$)\s*(.*)$/i.exec(s) || /^(\d+)\s*(soat|час[а-я]*|h)\.?(?:dan(?=\s))?\s*(?:keyin(?=\s))?(?=\s|$)\s*(.*)$/i.exec(s);
  if (m) { const n = Number(m[1]) * (/^(soat|час|h)/i.test(m[2]) ? 60 : 1); return n > 0 && m[3].trim() ? { at: new Date(nowD.getTime() + n * 60e3), text: m[3].trim() } : null; }
  let day = today;
  m = /^(ertaga|эртага|завтра)\s+(.*)$/i.exec(s); if (m) { day = addDays(today, 1); s = m[2]; }
  else { m = /^(bugun|бугун|сегодня)\s+(.*)$/i.exec(s); if (m) s = m[2]; }
  m = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\s+(.*)$/.exec(s);
  if (m) { const y = m[3] ? (m[3].length === 2 ? "20" + m[3] : m[3]) : today.slice(0, 4); day = y + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0"); s = m[4]; }
  m = /^(\d{1,2})[:.](\d{2})\s+(.+)$/.exec(s);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  let at = toUtc(day, m[1].padStart(2, "0") + ":" + m[2]);
  if (isNaN(at)) return null;
  if (at.getTime() <= nowD.getTime() && day === today && !/^(bugun|бугун|сегодня)/i.test(String(arg).trim())) at = new Date(at.getTime() + 864e5); // время прошло — завтра
  return at.getTime() > nowD.getTime() ? { at, text: m[3].trim() } : null;
}
// base64 (память диалога, фото и PDF для ИИ) — работает и в Node, и в Deno
export const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => Uint8Array.from(atob(String(s)), (c) => c.charCodeAt(0));
// список без ИИ: «truba PPR 20 — 50 m», «kran 1/2 10 ta» → { name, qty, unit }
export function parseList(text) {
  return String(text || "").split(/\n|;/).map((l) => l.replace(/^\s*(\d+[.)]|[-•*])\s+/, "").trim()).filter(Boolean).map((l) => {
    const m = /^(.*?)[\s—–:-]+(\d+(?:[.,]\d+)?)\s*(ta|та|шт|dona|дона|m|м|metr|метр|kg|кг|pcs)?\.?\s*$/i.exec(l);
    return m && m[1].trim() ? { name: m[1].replace(/[\s—–:-]+$/, "").trim(), qty: toNum(m[2]), unit: (m[3] || "").toLowerCase() } : { name: l, qty: 1, unit: "" };
  });
}
export const isLastDay = (iso) => addDays(iso, 1).slice(5, 7) !== iso.slice(5, 7);
export const PROMPTS = [
  { name: "obyekt", mark: "🔍 Поиск объекта", hint: "напишите название, клиента или телефон", ph: "например: Юнусабад" },
  { name: "narx", mark: "💲 Поиск цены", hint: "напишите название товара", ph: "например: кран 32" },
  { name: "sklad", mark: "📦 Поиск на складе", hint: "напишите название товара", ph: "например: труба 25" },
  { name: "q", mark: "🔍 Поиск", hint: "объект, клиент, товар или поставщик", ph: "например: Гульнора" },
];
export const SMETA_MARK = "📋 Смета:", NAK_MARK = "🧾 Накладная:", OBJ_PICK_MARK = "🏠 Выберите объект", NEWOBJ_MARK = "🆕 Новый объект";
// «Yunusobod 5-kv, Gulnora, 90 123 45 67» → { name, client, phone }
export function parseNewObj(t) {
  const parts = String(t || "").split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
  const isPh = (x) => /^\+?[\d\s()-]{7,}$/.test(x) && (x.match(/\d/g) || []).length >= 7;
  const phone = parts.find(isPh) || "", rest = parts.filter((x) => x !== phone);
  return { name: (rest[0] || "").slice(0, 120), client: (rest[1] || "").slice(0, 80), phone: phone.replace(/\s+/g, " ").slice(0, 30), address: rest.slice(2).join(", ").slice(0, 160) };
}
export const linkHash = (token) => createHash("sha256").update("tglink:" + token, "utf8").digest("hex");
export async function setupMenu(tg) {
  for (const scope of [{ type: "default" }, { type: "all_group_chats" }, { type: "all_chat_administrators" }]) await tg("deleteMyCommands", { scope });
  await tg("setMyCommands", { commands: MENU, scope: { type: "all_private_chats" } });
}

// ---------- бот ----------
// upload(method, params, { name, bytes, mime, field }) — отправка файла в Telegram (Excel клиенту, голосовое)
// file(file_id) → { bytes, path } — скачать файл из Telegram (голосовое, фото накладной, PDF)
// ai — makeAI (ai.mjs): свободные вопросы в личном чате и разбор «/…» без суммы цифрами; нет ключа — null
// voice — makeVoice (voice.mjs): распознавание голосовых и ответ голосом; memKey — ключ шифрования памяти диалога
// reader — makeGemini (gemini.mjs): чтение списков для сметы (бесплатно), при ошибке — Claude
// smeta: true — отдельный бот смет (@…smeta_bot): только личный чат, любой текст / фото / PDF / голос → смета
// zakaz: true — бот поставщиков (@…: заказы в группы поставщиков, их накладные → группа расходов)
// unified: true — один бот на всё: личный чат как у кассы + смета + заказы поставщикам; группы поставщиков — как zakaz, остальные — как касса
export function makeBot({ db, tg, now = () => new Date(), upload = null, ai = null, file = null, voice = null, memKey = "", reader = null, sheet = null, pdfPng = null, smeta = false, zakaz = false, unified = false }) {
  // unified: yagona Thermo bot — kassa (tg) + postavshiklar (zakaz) + smeta bitta botda (guruh turi bo'yicha ajratiladi)
  const SM = smeta || unified, ZKON = zakaz || unified;
  const nameOf = (u) => (u ? [u.first_name, u.last_name].filter(Boolean).join(" ") || (u.username ? "@" + u.username : "") : "") || "—";
  const send = (chat, text, extra = {}) => tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });
  async function cfg() {
    const rows = await db.select("requests", "mode=in.(" + CFG_MODE + "," + PEND_MODE + ")&select=id,mode,lines&order=created_at.asc");
    const c = rows.find((r) => r.mode === CFG_MODE), p = rows.find((r) => r.mode === PEND_MODE);
    const allowed = c && c.lines && Array.isArray(c.lines.allowed) ? c.lines.allowed : [];
    const pending = p && p.lines && Array.isArray(p.lines.groups) ? p.lines.groups : [];
    return { c, p, allowed, pending };
  }
  const isAllowed = (cf, chatId) => cf.allowed.some((g) => String(g.id) === String(chatId));
  // ---------- память групп: всё, что пишут в группы бота (bot_messages) — чтобы потом ответить «что прислали 23-го?» ----------
  const BOT_KEY = unified ? "thermo" : zakaz ? "zakaz" : "tg";
  const plain = (h) => String(h || "").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  function grpRow(msg) {
    const ch = msg.chat || {};
    let kind = "text", fileName = null;
    const f = msg.document || msg.audio || msg.video || msg.animation;
    if (msg.photo) kind = "photo";
    else if (msg.document) kind = "document";
    else if (msg.voice || msg.video_note) kind = "voice";
    else if (msg.video || msg.animation) kind = "video";
    else if (msg.audio) kind = "audio";
    else if (msg.sticker) kind = "sticker";
    else if (msg.location || msg.venue) kind = "location";
    else if (msg.contact) kind = "contact";
    else if (!msg.text) kind = "other";
    if (f && f.file_name) fileName = String(f.file_name).slice(0, 200);
    let text = String(msg.text || msg.caption || "");
    if (msg.contact) text = [msg.contact.first_name, msg.contact.last_name, msg.contact.phone_number].filter(Boolean).join(" ") + (text ? "\n" + text : "");
    if (msg.location) text = (msg.venue ? msg.venue.title + " · " + (msg.venue.address || "") + " · " : "") + msg.location.latitude + "," + msg.location.longitude;
    if (msg.sticker) text = msg.sticker.emoji || "";
    if (msg.voice || msg.video_note) text = (text ? text + " · " : "") + ((msg.voice || msg.video_note).duration || 0) + " сек";
    const fo = msg.forward_origin || null;
    const fwd = fo ? (fo.sender_user ? nameOf(fo.sender_user) : fo.sender_user_name || (fo.chat && fo.chat.title) || (fo.sender_chat && fo.sender_chat.title) || "") : msg.forward_from ? nameOf(msg.forward_from) : "";
    if (fwd) text = "↪ " + fwd + ": " + text;
    return { bot: BOT_KEY, chat_id: ch.id, chat_title: ch.title || null, msg_id: msg.message_id, at: new Date((msg.date || 0) * 1000 || now().getTime()).toISOString(),
      from_id: msg.from ? msg.from.id : null, from_name: msg.from ? nameOf(msg.from) : (msg.sender_chat && msg.sender_chat.title) || null,
      kind, text: text.slice(0, 4000) || null, file_name: fileName, reply_to: msg.reply_to_message ? msg.reply_to_message.message_id : null };
  }
  async function grpLog(msg, edited) {
    const ch = msg.chat || {};
    if (ch.type !== "group" && ch.type !== "supergroup") return;
    if (unified) { const z = await zkCfg(), id = String(ch.id); if (!z.sup[id] && z.exp !== id && !isAllowed(await cfg(), ch.id)) return; }
    else if (zakaz) { const z = await zkCfg(), id = String(ch.id); if (!z.sup[id] && z.exp !== id) return; }
    else if (!isAllowed(await cfg(), ch.id)) return;
    const row = grpRow(msg);
    if (edited) return db.update("bot_messages", "bot=eq." + BOT_KEY + "&chat_id=eq." + ch.id + "&msg_id=eq." + msg.message_id, { text: row.text, edited_at: now().toISOString() });
    try { await db.insert("bot_messages", row); } catch (e) { if (e.status !== 409) throw e; }
  }
  // что бот сам выложил в группу (накладная в группе расходов) — тоже в память
  async function grpSelf(chatId, msgId, html, kind, title) {
    if (!msgId) return;
    try { await db.insert("bot_messages", { bot: BOT_KEY, chat_id: Number(chatId), chat_title: title || null, msg_id: msgId, at: now().toISOString(), from_name: "🤖 bot", kind: kind || "text", text: plain(html).slice(0, 4000) }); }
    catch (e) { if (e.status !== 409) console.error("grp self:", e && e.message); }
  }
  async function grpNote(chatId, msgId, note) {
    if (!chatId || !msgId) return;
    try { await db.update("bot_messages", "bot=eq." + BOT_KEY + "&chat_id=eq." + chatId + "&msg_id=eq." + msgId, { note: String(note).slice(0, 4000) }); }
    catch (e) { console.error("grp note:", e && e.message); }
  }
  async function addPending(cf, chat) {
    if (cf.pending.some((g) => String(g.id) === String(chat.id))) return false;
    const groups = [...cf.pending, { id: String(chat.id), title: chat.title || "", at: now().toISOString() }].slice(-20);
    if (cf.p) await db.update("requests", "id=eq." + cf.p.id, { lines: { ...(cf.p.lines || {}), groups } });
    else await db.insert("requests", { mode: PEND_MODE, source: "config", lines: { groups } });
    return true;
  }
  async function migrate(cf, from, to) {
    if (!cf.c || !isAllowed(cf, from)) return;
    const allowed = cf.allowed.map((g) => (String(g.id) === String(from) ? { ...g, id: String(to) } : g));
    await db.update("requests", "id=eq." + cf.c.id, { lines: { ...cf.c.lines, allowed } });
  }
  // ---------- кто пишет: Telegram ↔ аккаунт программы (права — как в программе) ----------
  async function people() {
    const [rows, users] = await Promise.all([
      db.select("requests", "mode=in.(" + USERS_MODE + ",te_roles,te_perms)&select=id,mode,lines"),
      db.select("users", "select=id,username,name,role,status"),
    ]);
    const linkRow = rows.find((r) => r.mode === USERS_MODE) || null;
    const links = (linkRow && linkRow.lines && linkRow.lines.links && typeof linkRow.lines.links === "object" ? linkRow.lines.links : {}) || {};
    const data = { requests: rows };
    const roles = C.allRoles(data), uperms = C.userPermsOf(data);
    const live = (u) => !!u && (!u.status || u.status === "active") && u.role !== "staff";
    const nm = (u) => String((u && u.name) || "").trim() || (u && u.username) || "—";
    const accOf = (u) => C.accessOf(u, roles, uperms);
    const meOf = (tgId) => { const l = links[String(tgId)]; const u = l && users.find((x) => x.id === l.user_id); return live(u) ? { user: u, acc: accOf(u), name: nm(u), tg: String(tgId) } : null; };
    const all = () => Object.keys(links).map(meOf).filter(Boolean);
    return { linkRow, links, users, meOf, all, nm, accOf };
  }
  async function whoAmI(tgId) { try { return (await people()).meOf(tgId); } catch (e) { return null; } }
  const LOCKED = "🔒 Чтобы пользоваться ботом, подключите свой аккаунт: руководитель даст вам ссылку «Подключить» в программе (<b>Аккаунты → Telegram-бот</b>).";
  async function doLink(msg, token) {
    const chatId = msg.chat.id;
    const rows = await db.select("requests", "mode=eq." + LINK_MODE + "&select=id,lines");
    const h = linkHash(token);
    const row = rows.find((r) => r.lines && r.lines.hash === h);
    if (!row || !(Date.parse(row.lines.exp || 0) > now().getTime())) return send(chatId, "⛔️ Ссылка устарела или неверна. Попросите у руководителя новую (Аккаунты → Telegram-бот → «Подключить»).");
    const P = await people();
    const u = P.users.find((x) => x.id === row.lines.user_id);
    if (!u || (u.status && u.status !== "active")) return send(chatId, "⛔️ Этот аккаунт не активен.");
    // bu Telegram boshqa (faol) akkauntga ulangan — havolani boshqa odam ochib qo'ygan: qayta ulamaymiz, havola o'z egasi uchun qoladi
    const cur = P.links[String(msg.from.id)], cu = cur && cur.user_id !== u.id ? P.users.find((x) => x.id === cur.user_id) : null;
    if (cu && (!cu.status || cu.status === "active")) return send(chatId, "⛔️ Этот Telegram уже подключён к аккаунту <b>" + esc(P.nm(cu)) + "</b>.\nЭта ссылка — для <b>" + esc(P.nm(u)) + "</b>: пусть он откроет её из своего Telegram.\nЕсли этот Telegram теперь действительно принадлежит " + esc(P.nm(u)) + ", сначала в программе нажмите «Отключить» в строке " + esc(P.nm(cu)) + ".");
    const tgName = msg.from.username ? "@" + msg.from.username : nameOf(msg.from);
    const links = {};
    Object.entries(P.links).forEach(([k, v]) => { if (v && v.user_id !== u.id && k !== String(msg.from.id)) links[k] = v; });
    links[String(msg.from.id)] = { user_id: u.id, tg: tgName, at: now().toISOString() };
    try {
      if (P.linkRow) await db.update("requests", "id=eq." + P.linkRow.id, { lines: { ...(P.linkRow.lines || {}), links } });
      else await db.insert("requests", { mode: USERS_MODE, source: "config", lines: { links } });
    } catch (e) { return send(chatId, "⚠️ Не удалось подключить: " + esc(e.message).slice(0, 200)); }
    try { await db.del("requests", "id=eq." + row.id); } catch (e) {}
    try { await db.insert("audit_log", { action: "Telegram: подключён", entity: "user:" + u.id, detail: P.nm(u) + " ← Telegram " + tgName, user_name: "Telegram: " + tgName, role: "telegram", ts: now().toISOString() }); } catch (e) {}
    return send(chatId, "✅ Подключено: <b>" + esc(P.nm(u)) + "</b>\nВыберите вопрос 👇", { reply_markup: qkb(P.accOf(u)) });
  }
  let meName = null;
  const botMe = async () => { if (meName === null) { try { const r = await tg("getMe", {}); meName = (r && r.username) || ""; } catch (e) { meName = ""; } } return meName; };
  const NOT_ALLOWED = "⛔️ Эта группа ещё не разрешена.\nПусть руководитель разрешит её в программе (<b>Аккаунты → Telegram-бот</b>) — тогда бот заработает.";

  // курс для сумм: из сообщения или последний курс из операций программы
  async function setRate() { try { const r = (await db.select("requests", "mode=eq." + RATE_MODE + "&select=id,lines&limit=1"))[0]; return r || null; } catch (e) { return null; } }
  async function lastRate() {
    const sr = await setRate();
    if (sr && sr.lines && Number(sr.lines.rate) >= 1000) return Number(sr.lines.rate);
    let rows = [];
    try { rows = await db.select("finance_ops", "select=reason,created_at&reason=ilike.*" + encodeURIComponent("курс") + "*&order=created_at.desc&limit=20"); } catch (e) { rows = []; }
    for (const r of rows) { const m = /курс\s*([\d\s  .,]+)/.exec(r.reason || ""); if (m) { const v = toNum(m[1].trim()); if (v >= 1000) return v; } }
    return 0;
  }
  // что получится в программе: тип, статья, способ, сумма в $ (по курсу)
  function plan(p, d, c, rate) {
    const cats = d === "i" ? incCats() : expCats();
    const cat = cats[Math.min(Math.max(0, c), cats.length - 1)];
    const method = p.method === "card" ? "card" : p.method === "transfer" ? "transfer" : p.cur === "uzs" ? "uzs" : "usd";
    const pay = { method, cur: p.cur, usd: p.cur === "usd" ? p.v : "", uzs: p.cur === "uzs" ? p.v : "", rate: p.cur === "uzs" ? rate : "" };
    const usdAmt = p.cur === "usd" ? C.round2(p.v) : rate >= 1000 ? C.round2(p.v / rate) : 0;
    return { cat, cats, pay, usdAmt, method };
  }
  const METHOD_UZ = { cash: "наличные", card: "карта", transfer: "перечисление" };
  function view(p, d, c, rate, author) {
    const pl = plan(p, d, c, rate);
    const lines = [
      (d === "i" ? "💰 <b>Приход</b>" : "💸 <b>Расход</b>") + " · " + esc(pl.cat),
      "<b>" + (p.cur === "uzs" ? sum(p.v) : usd(p.v)) + "</b>" + (p.cur === "uzs" ? (pl.usdAmt ? " ≈ " + usd(pl.usdAmt) + " (курс " + C.fmtDot(rate) + ")" : " · ⚠️ курс не найден") : "") + " · " + METHOD_UZ[p.method],
      "Кто: " + esc(author),
      p.cur === "uzs" && !pl.usdAmt ? "Добавьте в сообщение курс: <code>kurs 12 600</code>" : "Внести в программу?",
    ];
    const k = d + ":" + pl.cats.indexOf(pl.cat);
    const kb = p.cur === "uzs" && !pl.usdAmt ? [[{ text: "❌ Нет", callback_data: "no" }]] : [
      [{ text: "✅ Внести", callback_data: "ok:" + k }, { text: "❌ Нет", callback_data: "no" }],
      [{ text: d === "i" ? "🔁 Сделать расходом" : "🔁 Сделать приходом", callback_data: "dir:" + k }, { text: "🏷 Категория", callback_data: "cat:" + k }],
    ];
    return { text: lines.join("\n"), reply_markup: { inline_keyboard: kb } };
  }
  function catKeyboard(d, c) {
    const cats = d === "i" ? incCats() : expCats();
    const rows = [];
    for (let i = 0; i < cats.length; i += 2) rows.push(cats.slice(i, i + 2).map((x, j) => ({ text: (i + j === c ? "• " : "") + x, callback_data: "setc:" + d + ":" + (i + j) })));
    rows.push([{ text: "⬅️ Назад", callback_data: "setc:" + d + ":" + c }]);
    return { inline_keyboard: rows };
  }
  const tgDate = (unix) => tzDate(new Date((unix || 0) * 1000 || now().getTime()));

  // ---------- бот поставщиков (zakaz): накладные поставщиков → группа расходов с объектом; прайсы — запоминает ----------
  // Заказы поставщикам, предложения «отправить?» и листы доставки больше не отправляются (старые листы доставки дорабатывают).
  async function zkCfg() {
    const rows = await db.select("requests", "mode=in.(" + ZK_CFG + "," + ZK_PEND + "," + ZK_ST + ")&select=id,mode,lines");
    const c = rows.find((r) => r.mode === ZK_CFG), p = rows.find((r) => r.mode === ZK_PEND), st = rows.find((r) => r.mode === ZK_ST);
    const L = (c && c.lines && typeof c.lines === "object" && !Array.isArray(c.lines) ? c.lines : {}) || {};
    return { c, p, st, auto: L.auto === true, sup: L.sup || {}, exp: L.exp ? String(L.exp) : "", pick: Array.isArray(L.pick) ? L.pick.map(String) : [], ord: Array.isArray(L.ord) ? L.ord.map(String) : [], groups: (p && p.lines && Array.isArray(p.lines.groups) ? p.lines.groups : []), k: (st && st.lines && st.lines.k) || {} };
  }
  async function zkPending(z, chat) {
    const gs = z.groups.filter((g) => String(g.id) !== String(chat.id));
    const groups = [...gs, { id: String(chat.id), title: chat.title || "", at: now().toISOString() }].slice(-60);
    if (z.p) await db.update("requests", "id=eq." + z.p.id, { lines: { ...(z.p.lines || {}), groups } });
    else await db.insert("requests", { mode: ZK_PEND, source: "config", lines: { groups } });
  }
  // бота удалили из группы — убираем её из списка в программе и из настроек (поставщик / расходы)
  async function zkGone(z, chat) {
    const id = String(chat.id);
    if (z.p && z.groups.some((g) => String(g.id) === id)) await db.update("requests", "id=eq." + z.p.id, { lines: { ...(z.p.lines || {}), groups: z.groups.filter((g) => String(g.id) !== id) } });
    if (z.c && (z.sup[id] || z.exp === id)) {
      const sup = { ...z.sup }; delete sup[id];
      await db.update("requests", "id=eq." + z.c.id, { lines: { ...(z.c.lines || {}), sup, exp: z.exp === id ? "" : z.exp } });
    }
  }
  async function zkSaveName() {
    const me = await botMe(); if (!me) return;
    const z = await zkCfg();
    if (z.p && z.p.lines && z.p.lines.bot === me) return;
    if (z.p) await db.update("requests", "id=eq." + z.p.id, { lines: { ...(z.p.lines || {}), bot: me } });
    else await db.insert("requests", { mode: ZK_PEND, source: "config", lines: { groups: [], bot: me } });
  }
  async function zkTick() { return []; } // расписание боту поставщиков больше не нужно
  // кто выбирает объект, если бот не уверен: отмеченные в программе (Аккаунты → Бот поставщиков), иначе руководители
  const zkBoss = (m) => isFull(m.acc) && canAsk(m.acc, "obyekt") && money$(m.acc);
  const zkPickers = (P, z) => { const all = P.all(); const sel = z.pick.length ? all.filter((m) => z.pick.includes(String(m.user.id))) : []; return sel.length ? sel : all.filter(zkBoss); };
  const zkCanPick = (me, z) => !!me && (z.pick.includes(String(me.user.id)) || zkBoss(me));
  const zkCanPrice = (me) => !!me && canAsk(me.acc, "obyekt") && money$(me.acc);
  // ---------- доставщик: старые листы доставки (новые не создаются) — «✅ Dostavleno» ещё работает ----------
  const zkDrivers = (P) => { const all = P.all(); const d = all.filter((m) => m.acc && m.acc.base === "driver"); return d.length ? d : all.filter((m) => canAsk(m.acc, "dostavka") && !isFull(m.acc)); };
  function zkTaskView(id, T, tgId) {
    const mine = T.drv && String(T.drv.tg) === String(tgId);
    const L = ["🚚 <b>Лист доставки</b> · " + esc(T.name || "—") + " · " + T.batch + "-я поставка", "", "<b>Забрать:</b>"];
    (T.ords || []).forEach((r, i) => {
      L.push((i + 1) + ". <b>" + esc(r.supName) + "</b>" + (r.phone || r.contact ? " · ☎ " + esc([r.phone, r.contact].filter(Boolean).join(", ")) : ""));
      (r.items || []).slice(0, 12).forEach((x) => L.push("   • " + esc(cut(x.name, 50)) + " — " + C.fmt(x.qty) + " " + esc(x.unit || "шт")));
      if ((r.items || []).length > 12) L.push("   …");
    });
    L.push("", "<b>Доставить:</b> " + esc(T.addr || "адреса нет") + (T.client || T.phone ? "\nКлиент: " + esc([T.client, T.phone].filter(Boolean).join(", ")) : "") + (T.master ? "\nМастер: " + esc(T.master) : ""));
    L.push("", "Доставщик: " + (T.drv ? "<b>" + esc(T.drv.name) + "</b>" : "—"));
    if (T.done) L.push("✅ <b>Доставлено</b> — клиенту доставлено (" + esc(T.done) + ")");
    const kb = [];
    if (!T.done) {
      if (!T.drv) kb.push([{ text: "🙋 Я отвезу", callback_data: "zc:" + id }]);
      else if (mine) kb.push([{ text: "✅ Доставлено", callback_data: "zd:" + id }]);
    }
    return { text: cut(L.join("\n"), 4000), reply_markup: { inline_keyboard: kb } };
  }
  async function zkTaskRefresh(row) {
    for (const mm of row.lines.msgs || []) { const v = zkTaskView(row.id, row.lines, mm.tg); try { await tg("editMessageText", { chat_id: mm.tg, message_id: mm.msg, text: v.text, parse_mode: "HTML", reply_markup: v.reply_markup }); } catch (e) {} }
  }
  async function zkDriverCb(act, id, n2, cq, ans) {
    const me = await whoAmI(cq.from && cq.from.id);
    if (!me) return ans("Ваш аккаунт не подключён (подключите через Thermo Engineering_bot)", true);
    if (!canAsk(me.acc, "dostavka")) return ans("Этот раздел вам не открыт", true);
    const row = /^[0-9a-f-]{36}$/i.test(id || "") ? (await db.select("requests", "id=eq." + id + "&mode=eq." + ZK_TASK + "&select=id,lines"))[0] : null;
    if (!row) return ans("Не найдено", true);
    const T = row.lines;
    if (T.done) return ans("Уже доставлено", true);
    if (act === "zc") {
      if (T.drv && String(T.drv.tg) !== String(me.tg)) return ans("Взял " + T.drv.name, true);
      T.drv = { user_id: me.user.id, name: me.name, tg: String(me.tg) };
      await db.update("requests", "id=eq." + row.id, { lines: T });
      await zkTaskRefresh(row);
      return ans("Закреплено за вами");
    }
    if (!T.drv || String(T.drv.tg) !== String(me.tg)) return ans("Это задание не ваше", true);
    if (act === "zd") {
      const n = await delivDo({ id: T.obj }, Number(T.batch) || 0, me);
      T.done = me.name; (T.ords || []).forEach((r) => { r.picked = true; });
      await db.update("requests", "id=eq." + row.id, { lines: T }); await zkTaskRefresh(row);
      if (T.byTg) { try { await send(T.byTg, "✅ <b>Доставлено</b> · " + esc(T.name) + " · " + T.batch + "-я поставка" + (n ? " (" + n + " поз.)" : "")); } catch (e) {} }
      return ans("Yetkazildi");
    }
    return ans();
  }
  // старые кнопки (заказ, «Tayyor», «Kiritish»): нажали — кнопки просто исчезают
  async function zkDropKb(cq, ans, text) {
    const m = cq.message || {};
    try { await tg("editMessageReplyMarkup", { chat_id: m.chat.id, message_id: m.message_id, reply_markup: { inline_keyboard: [] } }); } catch (e) {}
    return ans(text || "");
  }

  // ---------- накладная / прайс из группы поставщика ----------
  const ZK_DOC_SYS = "A supplier of a plumbing/heating materials buyer posted this image or PDF in a Telegram group. Decide what it is: \"invoice\" — накладная, счёт-фактура, hisob-faktura, товарный чек, отгрузка: goods with quantities sold/delivered to the buyer; \"return\" — возвратная накладная / накладная на возврат / возврат товара от покупателя / qaytarish / vozvrat: goods the BUYER RETURNED to the supplier (often titled «Возврат», or quantities/sums are negative — give qty and price as positive numbers); \"price\" — прайс-лист / narxlar: list of goods with prices, usually without quantities; \"other\" — anything else (photo of goods, chat screenshot, payment receipt, contract, advertisement). Reply with JSON only: {\"kind\":\"invoice\"|\"return\"|\"price\"|\"other\",\"supplier\":\"seller company name or empty\",\"number\":\"document number or empty\",\"date\":\"YYYY-MM-DD or empty\",\"currency\":\"uzs\"|\"usd\",\"buyer\":\"who/where the goods are for, if written anywhere on the document: buyer/recipient name, object, address, phone, notes or handwriting (покупатель, получатель, объект, адрес, примечание); else empty\",\"items\":[{\"name\":\"goods name with size\",\"code\":\"article/code or empty\",\"qty\":number,\"unit\":\"шт|м|кг|...\",\"price\":number}],\"total\":number}. For \"other\" items is []. For a price list qty is 0 and price is the wholesale/dealer price if several are given. price — per unit, without VAT if both are given. Numbers like «1 250 000,00» → 1250000. Use exactly what is written; do not invent lines.";
  const numv = (v) => (typeof v === "number" ? v : Number(String(v == null ? "" : v).replace(/[\s  ']/g, "").replace(/,(?=\d{1,2}$)/, ".").replace(/,/g, "").replace(/[^\d.\-]/g, "")) || 0);
  const unitOf = (u) => { u = String(u || "").trim().toLowerCase().replace(/\.$/, ""); return UNIT[u] || u.slice(0, 12); };
  const curOf = (c, prices) => { if (c === "usd" || c === "uzs") return c; const p = prices.filter((x) => x > 0).sort((a, b) => a - b); return (p[Math.floor(p.length / 2)] || 0) >= 1000 ? "uzs" : "usd"; };
  const SHEET_RE = /\.(xlsx|xlsm|xls|csv)$/i;
  // Excel: ищем строку-заголовок (название + цена); нет — спрашиваем ИИ по первым строкам
  const HK = { name: ["наименован", "назван", "товар", "номенклат", "продукц", "name", "nomi", "mahsulot", "tovar"], code: ["артикул", "код", "sku", "article", "kod"], unit: ["ед.", "ед ", "изм", "unit", "o'lchov"], qty: ["кол-во", "количеств", "кол.", "qty", "miqdor", "soni"], price: ["цена", "price", "narx", "стоимост"] };
  function zkHeader(row) {
    const h = row.map((c) => " " + low(c).trim() + " ");
    const col = (k, skip = []) => h.findIndex((x, i) => !skip.includes(i) && HK[k].some((w) => x.includes(w)));
    const name = col("name");
    if (name < 0) return null;
    const prices = h.map((x, i) => ({ x, i })).filter((p) => p.i !== name && HK.price.some((w) => p.x.includes(w)) && !/сумм|итог|jami|summa/.test(p.x));
    if (!prices.length) return null;
    const pr = (prices.find((p) => /опт|дилер|закуп|diler|ulgurji/.test(p.x)) || prices.find((p) => !/розн|чакан|retail/.test(p.x)) || prices[0]).i;
    return { name, price: pr, code: col("code", [name, pr]), unit: col("unit", [name, pr]), qty: col("qty", [name, pr]), cur: /\$|usd|у\.?е/.test(h[pr]) ? "usd" : /сум|so'm|uzs/.test(h[pr]) ? "uzs" : "" };
  }
  async function zkSheet(sheets, canAI, m) {
    const all = (sheets || []).filter((rows) => Array.isArray(rows) && rows.length);
    let best = null;
    for (const rows of all) { for (let r = 0; r < Math.min(rows.length, 25) && !best; r++) { const hd = zkHeader(rows[r] || []); if (hd) best = { rows, r, hd }; } if (best) break; }
    if (!best && canAI && ai && all.length) {
      const rows = all.sort((a, b) => b.length - a.length)[0];
      try {
        const j = await ai.json({ system: "These are the first rows of a supplier's Excel file (columns separated by |, 0-based). Find the header row and columns. Reply with JSON only: {\"header\":rowIndex,\"name\":col,\"price\":col (wholesale/dealer price if several),\"code\":col or -1,\"unit\":col or -1,\"qty\":col or -1,\"currency\":\"uzs\"|\"usd\"|\"\"}. If there is no list of goods with prices, {\"header\":-1}.", text: rows.slice(0, 25).map((r, i) => i + ": " + r.map((c) => String(c).slice(0, 40)).join(" | ")).join("\n"), maxTokens: 200, meter: m && m.fn });
        if (j && Number(j.header) >= 0 && Number(j.name) >= 0 && Number(j.price) >= 0) best = { rows, r: Number(j.header), hd: { name: Number(j.name), price: Number(j.price), code: Number(j.code), unit: Number(j.unit), qty: Number(j.qty), cur: j.currency || "" } };
      } catch (e) { console.error("zk sheet ai:", e && e.message); }
    }
    if (!best) return null;
    const { rows, r, hd } = best;
    const g = (row, i) => (i >= 0 ? row[i] : "");
    const items = rows.slice(r + 1).map((row) => ({ name: String(g(row, hd.name) || "").replace(/\s+/g, " ").trim().slice(0, 200), code: String(g(row, hd.code) || "").trim().slice(0, 40), unit: unitOf(g(row, hd.unit)), qty: numv(g(row, hd.qty)), price: numv(g(row, hd.price)) })).filter((x) => x.name && x.price > 0);
    if (!items.length) return null;
    const head = rows.slice(0, r + 1).map((x) => x.join(" ")).join(" ");
    const ret = hd.qty >= 0 && items.length <= 300 && /возврат|qaytar|vozvrat/i.test(head);
    const inv = hd.qty >= 0 && items.length <= 300 && items.some((x) => x.qty > 0) && /наклад|счет|счёт|фактур|hisob|отгруз|расход/i.test(head);
    if (ret) items.forEach((x) => { x.qty = Math.abs(x.qty); x.price = Math.abs(x.price); });
    return { kind: ret ? "return" : inv ? "invoice" : "price", currency: hd.cur, items, supplier: "", number: "", date: "" };
  }
  async function zkDoc(msg, z, supId) {
    const d = msg.document, src = mediaSource(msg);
    const isSheet = !!(d && !src && SHEET_RE.test(String(d.file_name || "")));
    if ((!src && !isSheet) || !file) return;
    if ((src ? src.size : Number(d.file_size) || 0) > 20e6) return;
    const st = ai ? await aiState() : { ok: false };
    const m = meterNew();
    try {
      if (isSheet) {
        if (!sheet) return;
        let sheets = null;
        try { const f = await file(d.file_id); sheets = await sheet(f.bytes, d.file_name); } catch (e) { console.error("zk sheet:", e && e.message); return; }
        const p = await zkSheet(sheets, st.ok, m);
        if (!p) return;
        return p.kind === "return" ? await zkReturn(msg, z, supId, p) : p.kind === "invoice" ? await zkInvoice(msg, z, supId, p) : await zkPrice(msg, z, supId, p);
      }
      if (!st.ok) return await zkInvoice(msg, z, supId, null, null); // ИИ нет / лимит — объект выберут люди
      let j = null;
      try {
        const f = await file(src.id);
        const block = src.pdf ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(f.bytes) } } : { type: "image", source: { type: "base64", media_type: src.mime, data: b64(f.bytes) } };
        j = await ai.json({ system: ZK_DOC_SYS, content: [block, { type: "text", text: "Документ." + (msg.caption ? " Подпись: " + msg.caption : "") }], maxTokens: 8000, meter: m.fn });
      } catch (e) { console.error("zk read:", e && e.message); }
      if (j && j.kind === "other") return;
      if (j && j.kind === "price") return await zkPrice(msg, z, supId, j);
      if (j && j.kind === "return") return await zkReturn(msg, z, supId, j);
      return await zkInvoice(msg, z, supId, j, m);
    } finally { await spend(m, null); }
  }
  // ---------- накладная: чья (объект + поставка) ----------
  const zkSupHead = (L) => "📦 <b>" + esc(String(L.supName || "Поставщик ?").toLocaleUpperCase("ru")) + "</b>";
  const zkMasterLine = (L) => (L.master ? ["👷 Мастер: <b>" + esc(L.master) + "</b>"] : []);
  // usta — obyekt kartochkasidan (Объекты → «Мастер»)
  async function zkMaster(oid) {
    if (!oid) return "";
    try {
      const o = (await db.select("objects", "id=eq." + oid + "&select=master,master_id"))[0];
      if (!o) return "";
      if (String(o.master || "").trim()) return String(o.master).trim();
      if (o.master_id) { const m = (await db.select("masters", "id=eq." + o.master_id + "&select=name"))[0]; return (m && String(m.name || "").trim()) || ""; }
    } catch (e) { console.error("zk master:", e && e.message); }
    return "";
  }
  const zkNumDate = (L) => [L.number ? "№" + esc(L.number) : "", /^\d{4}-\d{2}-\d{2}$/.test(L.date || "") ? dt(L.date) : ""].filter(Boolean).join(" · ");
  function zkCaption(L) {
    if (L.kind === "ret") return zkRetCaption(L);
    // поставщик, объект, мастер. № накладной, дату, сумму, номер поставки и расхождения в группу не пишем (решение руководителя 26.12.2026)
    const lines = [zkSupHead(L),
      L.obj ? "🏠 <b>" + esc(L.name || "—") + "</b>" : L.manual && L.name ? "🏠 <b>" + esc(L.name) + "</b>" : "🏠 Объект: не определён",
      ...zkMasterLine(L)];
    // расхождения с программой (⚠️ … — нет в накладной) в группу расходов НЕ пишем (решение руководителя 26.12.2026)
    return cut(lines.join("\n"), 1000);
  }
  const tok = (s) => new Set(mkey(s).split(" ").filter((w) => w.length > 1));
  const simil = nameSim;
  function zkDiff(ordItems, invItems) {
    const out = [];
    if (!invItems.length) return out;
    (ordItems || []).forEach((oi) => {
      const best = invItems.map((x) => ({ x, s: simil(oi.name, x.name) })).sort((a, b) => b.s - a.s)[0];
      if (!best || best.s < 0.5) out.push(String(oi.name || "").trim() + " — нет в накладной");
      else if (Math.abs((Number(best.x.qty) || 0) - (Number(oi.qty) || 0)) > 0.001) out.push(String(oi.name || "").trim() + ": в программе " + C.fmt(Number(oi.qty) || 0) + ", пришло " + C.fmt(best.x.qty));
    });
    return out;
  }
  // поставки этого поставщика в живых объектах: сначала по совпадению товаров, потом недоставленные и свежие
  // объект ещё «Черновик» / «Согласован» / «Тендер» — тоже ищем (Jamol aka zakazni qoralama obyektdan ham beradi); отменённые и закрытые — нет
  const zkObjOk = (o) => !!o && o.status !== "closed" && o.status !== "cancelled";
  // текст ↔ объект: имя, клиент, адрес, мастер, телефон (латиница/кириллица, окончания «-ga», «-ов» и т.п.)
  const ZK_STOP = new Set(["aka", "oka", "akam", "okam", "uka", "opa", "said", "akmal", "saidakmal", "saidakmaloka", "olmazor", "olmozor", "almazar", "siti", "city", "sklad", "jomiy", "jomi", "obekt", "obyekt", "obyekti", "obekti", "obj", "dom", "uy", "kv", "kvartira", "ul", "ulitsa", "kocha", "tuman", "rayon", "toshkent", "tashkent", "uchun", "dlya", "the", "va", "ooo", "mchj", "xk", "chp", "ip", "llc", "termo", "thermo", "engineering", "inzhiniring", "nakladnoy", "nakladnaya", "schet", "faktura", "pokupatel", "poluchatel", "adres", "tovar", "kotel", "kotyol", "nasos", "truba", "kran", "ppr"]);
  const zkToks = (t) => [...new Set(mkey(t).split(" ").filter((w) => w.length >= 3 && !ZK_STOP.has(w) && !/^\d{1,3}$/.test(w)))];
  const zkTokHit = (a, b) => (a === b) || (a.length >= 4 && b.length >= 4 && (a.startsWith(b.slice(0, Math.max(4, b.length - 2))) || b.startsWith(a.slice(0, Math.max(4, a.length - 2)))));
  function zkTextScore(o, ctxToks, ctxDigits, masters) {
    if (!ctxToks.length && !ctxDigits) return 0;
    const m = o.master_id && masters ? masters.get(o.master_id) : "";
    const fields = [[o.name, 1], [o.client, 1], [o.address, 0.7], [o.master || m, 0.5]];
    let sc = 0;
    fields.forEach(([f, w]) => { const T = zkToks(f); const hit = T.filter((t) => ctxToks.some((c) => zkTokHit(t, c))).length; if (hit) sc += w * Math.min(1, hit / Math.min(2, T.length)); });
    const ph = String(o.phone || "").replace(/\D/g, "").slice(-7);
    if (ph.length === 7 && ctxDigits.includes(ph)) sc += 1.5;
    return sc;
  }
  async function zkCands(supId, items, chatId = "", ctx = "", pre = null) {
    const objs = pre ? pre.objs : await db.all("objects");
    let masters = pre ? pre.masters : null; if (!pre) { try { masters = new Map((await db.all("masters", "", "id,name")).map((x) => [x.id, x.name])); } catch (e) {} }
    const ctxToks = zkToks(ctx), ctxDigits = String(ctx || "").replace(/\D/g, "");
    const old = tzDate(new Date(now().getTime() - 45 * 864e5));
    // заказы, отправленные в эту группу (ботом или сотрудником вручную), — такие поставки выше в списке
    const ordered = new Set();
    if (chatId) { try { (pre && pre.ords ? pre.ords : await db.select("requests", "mode=eq." + ZK_ORD + "&order=created_at.desc&limit=200&select=lines")).forEach((r) => { const L = r.lines || {}; if (L.obj && String(L.chat) === String(chatId)) ordered.add(L.obj + ":" + L.batch); }); } catch (e) {} }
    const out = [];
    for (const o of objs) {
      if (!zkObjOk(o)) continue;
      const tx = zkTextScore(o, ctxToks, ctxDigits, masters);
      let any = false;
      const bs = C.objBatches(o);
      for (const b of bs) {
        const all = (b.items || []).filter((i) => i && !i.from_warehouse);
        const its = all.filter((i) => !supId || i.supplier_id === supId);
        // товар этого поставщика в поставке — как раньше; нет — поставка всё равно в списке, если совпадают товары или текст
        const shipped = (its.length ? its : all).every((i) => C.isShipped(i)), d = String(b.date || "").slice(0, 10);
        if (shipped && d && d < old && !tx) continue; // старые доставленные поставки — не сравниваем (экономим время)
        const hitS = items.length && its.length ? items.filter((x) => its.some((y) => simil(x.name, y.name) >= 0.5)).length : 0;
        const hitA = items.length && all.length > its.length ? items.filter((x) => all.some((y) => simil(x.name, y.name) >= 0.5)).length : hitS;
        if (!its.length && !hitA && !tx) continue;
        const s = items.length ? Math.max(its.length ? hitS / Math.max(items.length, its.length, 1) : 0, 0.7 * hitA / Math.max(items.length, 1)) : 0;
        any = true;
        out.push({ o, b, its, s, tx, shipped: shipped ? 1 : 0, d, ord: ordered.has(o.id + ":" + b.no) ? 1 : 0 });
      }
      // объект найден по тексту, но поставок с товарами нет — последняя поставка (или 1-я)
      if (!any && tx >= 0.7) { const b = bs[bs.length - 1] || { no: 1, items: [], date: "" }; out.push({ o, b, its: [], s: 0, tx, shipped: 0, d: String(b.date || "").slice(0, 10), ord: 0 }); }
    }
    const sc = (c) => c.s + c.ord * 0.3 + Math.min(c.tx, 2) * 0.35;
    out.sort((a, b) => sc(b) - sc(a) || b.ord - a.ord || a.shipped - b.shipped || b.d.localeCompare(a.d));
    // мало вариантов — добавим последние живые объекты (для ИИ и чтобы выбрать кнопкой, а не вводить вручную)
    if (out.length < 6) {
      const have = new Set(out.map((c) => c.o.id));
      objs.filter((o) => zkObjOk(o) && !have.has(o.id)).sort((a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || ""))).slice(0, 8 - out.length)
        .forEach((o) => { const bs = C.objBatches(o), b = bs[bs.length - 1] || { no: 1, items: [], date: "" }; out.push({ o, b, its: [], s: 0, tx: 0, shipped: 0, d: String(b.date || "").slice(0, 10), ord: 0, fill: 1 }); });
    }
    return out;
  }
  // контекст накладной: покупатель/адрес с документа, подпись к фото, сообщения в группе за 6 часов до неё (кроме бота)
  async function zkContext(chatId, atIso, inv, caption) {
    const parts = [inv && inv.buyer, caption];
    try {
      const from = new Date(Date.parse(atIso) - 6 * 3600e3).toISOString();
      const rows = await db.select("bot_messages", "chat_id=eq." + chatId + "&at=gte." + from + "&at=lte." + atIso + "&kind=eq.text&order=at.desc&limit=12&select=from_name,text");
      rows.filter((r) => r.from_name !== "🤖 bot").forEach((r) => parts.push(String(r.text || "").slice(0, 300)));
    } catch (e) {}
    return parts.filter(Boolean).join("\n").slice(0, 2500);
  }
  // ИИ выбирает объект среди кандидатов (если товары/текст не дали уверенного ответа); дешёвая модель, только номер
  async function zkAiPick(L, cands, ctx, m) {
    if (!ai || !cands.length) return null;
    try { const st = await aiState(); if (!st.ok) return null; } catch (e) { return null; }
    const list = cands.slice(0, 12).map((c, i) => i + ") " + [c.o.name, c.o.client, c.o.address, c.o.master].filter(Boolean).join(" · ") + " · поставка " + c.b.no + (c.d ? " от " + c.d : "") + " · товары: " + (c.b.items || []).slice(0, 8).map((x) => x.name).join("; ")).join("\n");
    const inv = (L.items || []).slice(0, 15).map((x) => x.name + " — " + x.qty + " " + (x.unit || "")).join("; ");
    try {
      const j = await ai.json({ system: "A heating/plumbing installation company receives supplier invoices in Telegram and must attach each to one of its construction objects. Using the invoice goods, any buyer/address/notes and recent chat messages, choose the object the invoice belongs to. Be conservative: if nothing clearly points to one object, answer -1. Reply with JSON only: {\"pick\":index or -1,\"conf\":0..1,\"why\":\"reason in Russian, max 8 words\"}",
        text: "Поставщик: " + (L.supName || "?") + "\nТовары накладной: " + (inv || "—") + "\n\nТекст (с накладной, подпись, сообщения группы):\n" + (ctx || "—") + "\n\nОбъекты:\n" + list, maxTokens: 300, meter: m && m.fn });
      const i = j && j.pick != null && j.pick !== "" ? Number(j.pick) : NaN;
      if (Number.isInteger(i) && i >= 0 && i < Math.min(12, cands.length)) return { i, conf: Number(j.conf) || 0, why: String(j.why || "").slice(0, 120) };
    } catch (e) { console.error("zk ai pick:", e && e.message); }
    return null;
  }
  // ---------- накладная ↔ заказ/поставка: пары «товар + количество» ----------
  // код товара в названии поставщика («Код: 4039», «код товара - 4039 02», «TW-4005») — почти точное совпадение
  const zkCodes = (t) => new Set((String(t || "").match(/(?:код[^0-9]{0,14}|TW-?|\()\s*\d{4,5}(?!\d)/gi) || []).map((x) => x.replace(/\D/g, "")));
  function zkPairs(inv, its) {
    const cand = [], ci = inv.map((x) => zkCodes(x.name)), co = its.map((y) => zkCodes(y.name));
    inv.forEach((x, i) => its.forEach((y, j) => {
      let v = nameSim(x.name, y.name);
      if (v < 0.8 && [...ci[i]].some((c) => co[j].has(c))) v = 0.8;
      const eq = Math.abs((Number(x.qty) || 0) - (Number(y.qty) || 0)) < 0.001;
      if (v >= 0.5 || (v >= 0.3 && eq)) cand.push({ i, j, v: v + (eq ? 0.5 : 0), eq });
    }));
    cand.sort((a, b) => b.v - a.v);
    const ui = new Set(), uj = new Set(); let n = 0, q = 0;
    for (const c of cand) { if (ui.has(c.i) || uj.has(c.j)) continue; ui.add(c.i); uj.add(c.j); n++; if (c.eq) q++; }
    const cov = n / Math.max(inv.length, 1);
    return { n, q, cov, v: cov * 0.6 + (q / Math.max(inv.length, 1)) * 0.4 + (n / Math.max(its.length, 1)) * 0.2 };
  }
  // лучший вариант — только если совпала хотя бы половина товаров, есть совпадение по количеству
  // и другой объект заметно хуже; иначе null (бот не гадает, а спрашивает). Проверено на 53 накладных 12.2026: 29 ✅, ошибок 0.
  function zkBest(inv, list) {
    if (!inv.length || !list.length) return null;
    const c = list.map((x) => ({ x, s: zkPairs(inv, x.items || []) })).sort((a, b) => b.s.v - a.s.v);
    const a = c[0], b = c.find((y) => y.x.obj !== a.x.obj);
    return a.s.cov >= 0.5 && a.s.q >= 1 && a.s.v - (b ? b.s.v : 0) >= 0.3 ? a : null;
  }
  // открытые заказы этой группы за 14 дней (бот, картинка из программы или текст сотрудника) — с объектом
  async function zkOrders(chatId, supId) {
    const from = new Date(now().getTime() - 14 * 864e5).toISOString();
    return (await db.select("requests", "mode=eq." + ZK_ORD + "&created_at=gte." + from + "&order=created_at.desc&limit=300&select=id,created_at,lines"))
      .filter((r) => r.lines && r.lines.obj && String(r.lines.chat) === String(chatId) && (!supId || r.lines.sup === supId));
  }
  // догадка ✅: заказ (товары + количество) → поставки программы за 10 дней. Текст и ИИ только поднимают вариант в списке, ✅ не ставят
  // (решение 30.12.2026: «бот точно не знает — не гадает, а спрашивает»). Возвращает { all, guess, why, sure }
  async function zkGuess(L, supId, chatId, ctx, m, pre = null) {
    let all = await zkCands(supId, L.items || [], chatId, ctx, pre);
    const items = L.items || [], edge = tzDate(new Date(now().getTime() - 10 * 864e5));
    const up = (obj, batch) => { const i = all.findIndex((c) => c.o.id === obj && Number(c.b.no) === Number(batch)); if (i > 0) all = [all[i], ...all.filter((_, k) => k !== i)]; return i >= 0; };
    let ords = [];
    try { ords = pre ? (pre.ords || []).filter((r) => r.lines && r.lines.obj && String(r.lines.chat) === String(chatId)) : await zkOrders(chatId, supId); } catch (e) {}
    const bo = zkBest(items, ords.map((r) => ({ obj: r.lines.obj, batch: r.lines.batch, items: r.lines.items || [], id: r.id })));
    const bb = zkBest(items, all.filter((c) => !c.fill && c.its.length && (!c.d || c.d >= edge)).map((c) => ({ obj: c.o.id, batch: c.b.no, items: c.its })));
    // заказ и поставка указывают на разные объекты — не уверены
    if (bo && !(bb && bb.x.obj !== bo.x.obj) && up(bo.x.obj, bo.x.batch)) return { all, guess: 0, why: "совпал заказ", sure: true, ord: bo.x.id || null };
    if (bb && !bo && up(bb.x.obj, bb.x.batch)) return { all, guess: 0, why: "совпали товары и количество", sure: true };
    if (all.length) { const p = await zkAiPick(L, all, ctx, m); if (p && p.conf >= 0.6) { const c = all[p.i]; all = [c, ...all.filter((x) => x !== c)]; } }
    return { all, guess: -1, why: "", sure: false };
  }
  async function zkInvoice(msg, z, supId, inv, m = null) {
    const chatId = String(msg.chat.id);
    const sups = await db.all("suppliers", "", "id,name");
    const raw = normItems(inv && inv.items);
    const cur = curOf(inv && inv.currency, raw.map((i) => i.price));
    const rate = cur === "uzs" ? await rateAt(tzDate(now())) : 0;
    const items = raw.map((i) => ({ name: i.name, qty: i.qty, unit: i.unit, price: i.price, cost: cur === "uzs" ? (rate >= 1000 ? C.round2(i.price / rate) : 0) : C.round2(i.price) }));
    const ctx = await zkContext(chatId, now().toISOString(), inv, msg.caption || "");
    const G = await zkGuess({ items, supName: (sups.find((s) => s.id === supId) || {}).name || (inv && inv.supplier) || "" }, supId, chatId, ctx, m);
    const all = G.all, sure = G.sure;
    // в группу расходов — только после подтверждения выбирающего («Объект выбирает»): уверенный вариант бота — первым, с ✅
    const L = { kind: "inv", sup: supId || null, supName: (sups.find((s) => s.id === supId) || {}).name || (inv && inv.supplier) || "", chat: chatId, msg: msg.message_id,
      obj: null, name: "", batch: null, diff: [], guess: G.guess, why: G.why, buyer: String((inv && inv.buyer) || "").slice(0, 200),
      cands: all.slice(0, 6).map((c) => ({ obj: c.o.id, name: c.o.name || "", batch: c.b.no, draft: !C.isLive(c.o) })),
      items, cur, rate, total: numv(inv && inv.total), number: String((inv && inv.number) || "").slice(0, 40), date: (inv && inv.date) || "", at: now().toISOString(),
      fuid: fuidOf(msg), img: zkImg(msg), md: Number(msg.date) || null };
    // накладная на наш заказ: ответ на сообщение заказа или совпал сам заказ (zkGuess) — объект известен
    const rid = msg.reply_to_message && msg.reply_to_message.message_id;
    const isOrd = (r, id) => Number(r.lines.msg) === Number(id) || (r.lines.msgs || []).some((x) => Number(x) === Number(id));
    const ords = rid || G.ord ? await zkOrders(chatId, supId) : [];
    const ord = (rid && ords.find((r) => isOrd(r, rid))) || (G.ord && ords.find((r) => r.id === G.ord)) || null;
    // та же накладная (поставщик + номер) уже приходила за 14 дней — предупредить; сама в расходы второй раз не уходит
    const sumOf = (X) => (X.items || []).reduce((a, x) => a + (Number(x.qty) || 0) * (Number(x.price) || 0), 0) || Number(X.total) || 0;
    if (L.number && L.sup) {
      const since14 = new Date(now().getTime() - 14 * 864e5).toISOString();
      const prev = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since14 + "&order=created_at.desc&limit=300&select=id,created_at,lines"))
        .find((r) => r.lines && r.lines.sup === L.sup && String(r.lines.number || "").trim().toLowerCase() === L.number.trim().toLowerCase() && !/^(дубль|повтор)/.test(String(r.lines.skip || "")));
      if (prev) {
        const a = sumOf(prev.lines), b = sumOf(L), P = prev.lines;
        L.rep = { id: prev.id, at: prev.created_at, same: Math.abs(a - b) < 0.01, was: a, now: b, sent: !!(P.expMsg || P.fwd), obj: P.name || "" };
      }
    }
    // накладная на наш заказ: объект заказа — первым с ✅, но в группу расходов — только после подтверждения (решение руководителя 24.12.2026)
    if (ord) {
      const O = ord.lines;
      const c0 = { obj: O.obj, name: O.name || "", batch: O.batch, draft: false };
      L.cands = [c0, ...(L.cands || []).filter((c) => !(c.obj === O.obj && Number(c.batch) === Number(O.batch)))].slice(0, 6);
      L.guess = 0; L.why = rid && isOrd(ord, rid) ? "ответ на заказ" : "совпал заказ"; L.ord = ord.id; L.ordBy = O.byTg || null;
    }
    const row = (await db.insert("requests", { mode: ZK_INV, source: "config", lines: L }))[0];
    if (!row) return;
    return zkAsk(row.id, L, z);
  }
  // ---------- возвратная накладная поставщика: наш ли это возврат и не посчитал ли поставщик меньше ----------
  // наши возвраты этому поставщику (программа, 90 дней): одно оформление возврата (batch_id) или день + объект; уже сверенные — не предлагаем
  async function zkOurReturns(supId) {
    if (!supId) return [];
    const since = tzDate(new Date(now().getTime() - 90 * 864e5));
    const ops = (await db.select("finance_ops", "type=eq.return&supplier_id=eq." + supId + "&select=id,object_id,product_name,qty,unit,cost_amount,op_date,batch_id,voided")).filter((x) => !x.voided && String(x.op_date || "") >= since);
    if (!ops.length) return [];
    const used = new Set();
    (await db.select("requests", "mode=eq." + ZK_INV + "&order=created_at.desc&limit=300&select=lines")).forEach((r) => { const L = r.lines || {}; if (L.kind === "ret" && L.retKey) used.add(L.retKey); });
    const objs = await db.all("objects", "", "id,name");
    const g = new Map();
    ops.forEach((x) => {
      const k = x.batch_id || String(x.op_date) + ":" + (x.object_id || "wh");
      const e = g.get(k) || { key: k, date: String(x.op_date || "").slice(0, 10), obj: x.object_id || null, items: [] };
      const q = Number(x.qty) || 0, sm = Number(x.cost_amount) || 0;
      e.items.push({ name: String(x.product_name || "").slice(0, 120), qty: q, unit: x.unit || "", cost: q ? C.round2(sm / q) : 0, sum: sm });
      g.set(k, e);
    });
    return [...g.values()].filter((e) => !used.has(e.key)).map((e) => ({ ...e, name: e.obj ? (objs.find((o) => o.id === e.obj) || {}).name || "Объект" : "Sklad Thermo", sum: C.round2(e.items.reduce((a, i) => a + i.sum, 0)) }))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }
  // сверка в $: что мы вернули (себестоимость в программе) ↔ что поставщик записал
  function zkRetCmp(our, L) {
    const inv = (L.items || []).map((x) => ({ ...x, usd: L.cur === "uzs" ? (L.rate >= 1000 ? (Number(x.price) || 0) / L.rate : 0) : Number(x.price) || 0 }));
    const lines = [], used = new Set();
    let ourSum = 0;
    (our.items || []).forEach((o) => {
      ourSum += o.sum;
      const best = inv.map((x, i) => ({ x, i, s: nameSim(o.name, x.name) })).filter((b) => !used.has(b.i)).sort((a, b) => b.s - a.s)[0];
      if (!best || best.s < 0.5) { lines.push(esc(cut(o.name, 32)) + " — нет в накладной возврата (" + C.fmt(o.qty) + " " + esc(o.unit) + ", " + usd(o.sum) + ")"); return; }
      used.add(best.i);
      const q = Number(best.x.qty) || 0;
      if (q + 0.001 < o.qty) lines.push(esc(cut(o.name, 32)) + ": мы вернули " + C.fmt(o.qty) + ", они написали " + C.fmt(q));
      if (best.x.usd > 0 && o.cost > 0 && best.x.usd < o.cost * 0.99) lines.push(esc(cut(o.name, 32)) + ": цена " + usd(C.round2(best.x.usd)) + " вместо " + usd(o.cost));
    });
    let theirSum = inv.reduce((a, x) => a + (Number(x.qty) || 0) * x.usd, 0);
    if (!theirSum) theirSum = L.cur === "uzs" ? (L.rate >= 1000 ? (Number(L.total) || 0) / L.rate : 0) : Number(L.total) || 0;
    const extra = inv.filter((x, i) => !used.has(i)).map((x) => esc(cut(x.name, 32)));
    ourSum = C.round2(ourSum); theirSum = C.round2(theirSum);
    const less = theirSum > 0 && theirSum + 0.5 < ourSum;
    return { lines, ourSum, theirSum, less, diff: C.round2(ourSum - theirSum), extra };
  }
  async function zkReturn(msg, z, supId, inv) {
    const sups = await db.all("suppliers", "", "id,name");
    const raw = normItems(inv && inv.items).map((i) => ({ ...i, qty: Math.abs(i.qty), price: Math.abs(i.price) }));
    const cur = curOf(inv && inv.currency, raw.map((i) => i.price));
    const rate = cur === "uzs" ? await rateAt(tzDate(now())) : 0;
    const items = raw.map((i) => ({ name: i.name, qty: i.qty, unit: i.unit, price: i.price, cost: cur === "uzs" ? (rate >= 1000 ? C.round2(i.price / rate) : 0) : C.round2(i.price) }));
    const ours = await zkOurReturns(supId);
    const sc = (g) => (items.length ? items.filter((x) => g.items.some((y) => nameSim(x.name, y.name) >= 0.5)).length / Math.max(items.length, g.items.length, 1) : 0);
    const all = ours.map((g) => ({ g, s: sc(g) })).sort((a, b) => b.s - a.s || String(b.g.date).localeCompare(String(a.g.date)));
    const b0 = all[0], b1 = all[1];
    const sure = !!b0 && items.length > 0 && ((b0.s >= 0.5 && (!b1 || b1.s < b0.s * 0.7)) || (all.length === 1 && b0.s >= 0.3));
    const L = { kind: "ret", sup: supId || null, supName: (sups.find((s) => s.id === supId) || {}).name || (inv && inv.supplier) || "", chat: String(msg.chat.id), msg: msg.message_id,
      obj: null, retKey: null, name: "", guess: sure ? 0 : -1,
      cands: all.slice(0, 6).map((x) => ({ key: x.g.key, name: x.g.name, date: x.g.date, obj: x.g.obj, sum: x.g.sum, items: x.g.items })),
      items, cur, rate, total: Math.abs(numv(inv && inv.total)), number: String((inv && inv.number) || "").slice(0, 40), date: (inv && inv.date) || "", at: now().toISOString(), fuid: fuidOf(msg), img: zkImg(msg), md: Number(msg.date) || null };
    const row = (await db.insert("requests", { mode: ZK_INV, source: "config", lines: L }))[0];
    if (!row) return;
    return zkAsk(row.id, L, z);
  }
  function zkRetSumText(L, tot) { return tot ? (L.cur === "uzs" ? sum(tot) + (L.rate >= 1000 ? " ≈ " + usd(C.round2(tot / L.rate)) : "") : usd(tot)) : ""; }
  function zkRetAskText(L, tot, g) {
    const c = g ? zkRetCmp(g, L) : null;
    return cut("↩️ <b>Накладная ВОЗВРАТА</b> · " + esc(L.supName || "?") + (L.number ? " · №" + esc(L.number) : "") + (tot ? " · " + zkRetSumText(L, tot) : "") +
      (g ? "\nБот предполагает: ↩️ <b>" + esc(g.name) + "</b> · " + dt(g.date) + " · мы вернули " + usd(g.sum) + (c && c.less ? "\n⚠️ <b>Посчитано меньше</b>: разница " + usd(c.diff) : c && c.lines.length ? "\n⚠️ Есть расхождения" : "") : "") +
      "\n" + ((L.cands || []).length ? "Какой это наш возврат? Выберите — сверю и отправлю в группу расходов." : "В программе нет возвратов этому поставщику (90 дней)."), 1000);
  }
  function zkRetCaption(L) {
    const it = L.items || [];
    const tot = it.reduce((a, x) => a + (Number(x.qty) || 0) * (Number(x.price) || 0), 0) || Number(L.total) || 0;
    const lines = ["↩️ <b>ВОЗВРАТ</b> · " + zkSupHead(L).replace(/^📦 /, ""),
      L.retKey ? "🏠 <b>" + esc(L.name || "—") + "</b> · " + dt(L.retDate) : L.manual && L.name ? "🏠 <b>" + esc(L.name) + "</b>" : "🏠 Объект: не определён",
      ...zkMasterLine(L),
      ...(zkNumDate(L) ? ["🧾 " + zkNumDate(L)] : []),
      tot ? "Сумма: <b>" + zkRetSumText(L, tot) + "</b>" + (it.length ? " · " + it.length + " поз." : "") : "Сумма: не прочитана"];
    const c = L.cmp;
    if (c) {
      if (c.less) lines.push("⚠️ <b>ПОСЧИТАНО МЕНЬШЕ</b>: мы вернули " + usd(c.ourSum) + ", они написали " + usd(c.theirSum) + " — разница <b>" + usd(c.diff) + "</b>");
      c.lines.slice(0, 6).forEach((x) => lines.push("⚠️ " + x));
      if (!c.less && !c.lines.length) lines.push("✅ Совпадает с возвратом в программе (" + usd(c.ourSum) + ")");
      if (c.extra.length) lines.push("ℹ️ Нет в программе: " + c.extra.slice(0, 3).join("; "));
    } else lines.push("ℹ️ С возвратом в программе не сверялось");
    return cut(lines.join("\n"), 1000);
  }
  // в группу расходов: копия фото / PDF с подписью (объект, поставщик, сумма, расхождения) — без кнопок
  // уже отправленные в группу расходов накладные — подпись заново по текущему виду (поставщик / объект / мастер)
  async function zkRecaption() {
    const rows = await db.select("requests", "mode=eq." + ZK_INV + "&order=created_at.asc&limit=500&select=id,lines");
    const out = { total: 0, edited: 0, same: 0, failed: 0 };
    for (const r of rows) {
      let L = r.lines;
      if (!L || !L.exp || !L.expMsg) continue;
      out.total++;
      if ((L.obj || L.retObj) && !L.master) L = { ...L, master: await zkMaster(L.obj || L.retObj) };
      const cap = zkCaption(L) + (L.skip ? "\n❌ Не нужно (" + esc(L.skip) + ")" : "");
      const q = { chat_id: L.exp, message_id: L.expMsg, parse_mode: "HTML" };
      let res = "failed";
      for (const [m, k] of [["editMessageCaption", "caption"], ["editMessageText", "text"]]) {
        try { await tg(m, { ...q, [k]: cap }); res = "edited"; break; }
        catch (e) { const t = String((e && e.message) || e); if (/not modified/i.test(t)) { res = "same"; break; } if (!/no caption|no text|there is no|can't be edited|MESSAGE_ID_INVALID|not found/i.test(t)) { console.error("zk recaption:", t); break; } }
      }
      out[res]++;
      if (L !== r.lines) await db.update("requests", "id=eq." + r.id, { lines: L });
    }
    return out;
  }
  // накладная словами — для памяти групп (поиск по поставщику, №, объекту, товарам)
  function zkNoteText(L) {
    const it = L.items || [];
    const tot = it.reduce((a, x) => a + (Number(x.qty) || 0) * (Number(x.price) || 0), 0) || Number(L.total) || 0;
    return [(L.kind === "ret" ? "Возврат" : "Накладная") + ": " + (L.supName || "?"), L.number ? "№" + L.number : "", L.date || "",
      tot ? "сумма " + (L.cur === "uzs" ? sum(tot) : usd(tot)) : "", L.name ? "объект: " + L.name + (L.batch ? " (" + L.batch + "-я поставка)" : "") : "",
      L.master ? "мастер: " + L.master : "", it.length ? "товары: " + it.map((x) => [x.name, x.qty, x.unit, x.price ? "× " + x.price : ""].filter((v) => v !== "" && v != null).join(" ")).join("; ") : ""]
      .filter(Boolean).join(" · ");
  }
  // накладная, присланная ФАЙЛОМ (PNG, JPG, PDF): всегда отправляем как фото — Telegram сам делает из неё JPG (просьба руководителя 28.12.2026)
  const zkImg = (m) => { const s = m && m.document ? mediaSource(m) : null; return s ? (s.pdf ? { id: s.id, pdf: true } : { id: s.id, mime: s.mime }) : null; };
  // копия накладной: файл-картинка / PDF → фото JPG (L.jpg — готовое фото, второй раз не загружаем); фото, Excel, длинный PDF — копией, как есть
  async function zkCopy(L, p) {
    if (L.jpg && L.jpg.id) { try { return await tg("sendPhoto", { ...p, photo: L.jpg.id }); } catch (e) { console.error("zk jpg:", e && e.message); } }
    else if (L.img && L.img.id && !L.img.noJpg && upload && file) {
      try {
        let f = await file(L.img.id), mime = L.img.mime;
        if (L.img.pdf) { const b = pdfPng ? await pdfPng(f.bytes) : null; if (!b) { L.img = { ...L.img, noJpg: true }; throw new Error("PDF остаётся файлом"); } f = { bytes: b }; mime = "image/png"; }
        const r = await upload("sendPhoto", { ...p, ...(p.reply_markup ? { reply_markup: JSON.stringify(p.reply_markup) } : {}) },
          { field: "photo", name: "nakladnaya." + ({ "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[mime] || "jpg"), bytes: f.bytes, mime });
        const ph = r && r.photo && r.photo[r.photo.length - 1];
        if (ph) L.jpg = { id: ph.file_id, fu: ph.file_unique_id || "" };
        return r;
      } catch (e) { console.error("zk jpg:", e && e.message); }
    }
    return tg("copyMessage", { ...p, from_chat_id: L.chat, message_id: L.msg });
  }
  async function zkPost(id, L, z) {
    if (!z.exp) return L;
    // накладная без объекта в группу расходов не идёт (решение руководителя 24.12.2026): ждёт выбора в личке
    if (L.kind !== "ret" && !L.obj && !(L.manual && L.name)) return L;
    if ((L.obj || L.retObj) && L.master == null) L = { ...L, master: await zkMaster(L.obj || L.retObj) };
    const cap = zkCaption(L);
    let r = null;
    try { r = await zkCopy(L, { chat_id: z.exp, caption: cap, parse_mode: "HTML" }); }
    catch (e) { console.error("zk copy:", e && e.message); try { r = await send(z.exp, cap); } catch (e2) {} }
    L = { ...L, exp: z.exp, expMsg: (r && r.message_id) || null };
    await db.update("requests", "id=eq." + id, { lines: L });
    const note = zkNoteText(L);
    await grpNote(L.chat, L.msg, note);
    await grpSelf(z.exp, L.expMsg, cap + "\n" + note, "document");
    if (L.rep && L.expMsg) { try { await zkDropOld({ ...L, id }, z); } catch (e) { console.error("zk drop old:", e && e.message); } }
    await zkIdleWarn(L);
    return L;
  }
  const tgLink = (chat, msg) => (/^-100\d+$/.test(String(chat)) ? "https://t.me/c/" + String(chat).slice(4) + "/" + msg : "");
  // в группе расходов от одной накладной (поставщик + номер) остаётся только последняя: старую убрать, пометить «заменена»
  async function zkDropOld(L, z) {
    const prev = (await db.select("requests", "id=eq." + L.rep.id + "&mode=eq." + ZK_INV + "&select=id,lines"))[0];
    if (!prev) return;
    const P = prev.lines, where = P.expMsg ? { chat: P.exp, msg: P.expMsg } : P.fwd && P.fwd.msg ? { chat: P.fwd.chat || z.exp, msg: P.fwd.msg } : null;
    let gone = !where;
    if (where) { try { await tg("deleteMessage", { chat_id: where.chat, message_id: where.msg }); gone = true; } catch (e) { gone = /not found/i.test(String(e && e.message)); } }
    const P2 = { ...P, skip: "повтор: заменена новой (" + tzTime(now()) + ")", replacedBy: L.expMsg, repNew: L.id || null };
    await db.update("requests", "id=eq." + prev.id, { lines: P2 });
    await zkPmDone(P2, "♻️ Заменена новой такой же накладной");
    if (!gone && where) {
      const t = "⚠️ " + esc(L.supName || "") + " №" + esc(L.number || "") + ": новая накладная отправлена в группу расходов, а старую бот убрать не смог — удалите её вручную" + (tgLink(where.chat, where.msg) ? ": " + tgLink(where.chat, where.msg) : ".");
      for (const m of zkPickers(await people(), z)) { try { await send(m.tg, t); } catch (e) {} }
    }
  }
  // кнопка на уже разобранной карточке: сказать понятно, что с накладной, и убрать карточку из лички
  async function zkAlready(row, ans) {
    const L = row.lines;
    let t;
    if (/^повтор: заменена/.test(String(L.skip || "")) && L.repNew) {
      const n = (await db.select("requests", "id=eq." + L.repNew + "&select=lines"))[0];
      const N = (n && n.lines) || {};
      t = "Эта накладная пришла ещё раз — в группе расходов уже новая: " + (N.name ? "🏠 " + N.name : "") + (N.by ? " (" + N.by + ")" : "");
    } else if (/^повтор/.test(String(L.skip || ""))) t = "Это повтор накладной — в группе уже есть такая";
    else if (L.skip) t = "Отмечено «Не нужно»" + (typeof L.skip === "string" && !/^повтор/.test(L.skip) ? " (" + L.skip + ")" : "");
    else if (L.fwd) t = "Уже в группе расходов — переслал " + (L.fwd.by || "сотрудник") + (L.name ? " · 🏠 " + L.name : "");
    else if (L.obj || L.manual) t = "Уже отправлено в группу расходов: 🏠 " + (L.name || "—") + (L.by ? " (" + L.by + ")" : "");
    else t = "Уже разобрано" + (L.by ? ": " + L.by : "");
    await ans(cut(t, 190), true);
    await zkPmDone(L, "✅ " + esc(t));
  }
  // уже отправлена в расходы без объекта (через 2 ч) — объект выбрали позже: исправить подпись того же сообщения, не слать второе
  async function zkPostOrFix(id, L, z) {
    if (L.fwd) { // уже в «Rasxodlar» (переслал сотрудник) — только запоминаем объект
      L = { ...L, wait: null };
      await db.update("requests", "id=eq." + id, { lines: L });
      await zkPmDone(L, zkFwdDoneText(L));
      return L;
    }
    if (!(L.auto && L.expMsg && L.exp)) return zkPost(id, L, z);
    if ((L.obj || L.retObj) && L.master == null) L = { ...L, master: await zkMaster(L.obj || L.retObj) };
    const cap = zkCaption(L);
    try { await tg("editMessageCaption", { chat_id: L.exp, message_id: L.expMsg, caption: cap, parse_mode: "HTML" }); }
    catch (e) { try { await tg("editMessageText", { chat_id: L.exp, message_id: L.expMsg, text: cap, parse_mode: "HTML" }); } catch (e2) { return zkPost(id, { ...L, auto: false }, z); } }
    L = { ...L, auto: false, fixed: now().toISOString() };
    await db.update("requests", "id=eq." + id, { lines: L });
    await grpNote(L.chat, L.msg, zkNoteText(L));
    await zkIdleWarn(L);
    return L;
  }
  // 2 часа никто не выбрал объект — в группу расходов «объект не определён»; карточки у выбирающих остаются: объект можно выбрать позже
  const ZK_AUTO_FROM = "2026-12-22T19:00:00Z"; // с 23.12 00:00 по Ташкенту (утренние 23.12 отправлены по просьбе руководителя); // старые (до включения) — не трогаем, чтобы не засыпать группу
  const zkWaiting = (L) => (L.kind === "inv" || L.kind === "ret") && !L.obj && !L.retKey && !L.skip && !L.manual && !L.done && !L.fwd;
  async function zkAutoPost() {
    const z = await zkCfg();
    // ВЫКЛЮЧЕНО 23.12.2026: T E сам пересылает накладные в «Rasxodlar» с подписью объекта — бот дублировал. Включить: te_zk.auto = true
    if (!z.exp || z.auto !== true) return 0;
    const before = new Date(now().getTime() - 2 * 3600e3).toISOString();
    const rows = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + ZK_AUTO_FROM + "&created_at=lte." + before + "&order=created_at.asc&limit=10&select=id,lines"))
      .filter((r) => r.lines && zkWaiting(r.lines) && !r.lines.noobj && !r.lines.expMsg && Array.isArray(r.lines.pm) && r.lines.pm.length);
    for (const r of rows) {
      let L = { ...r.lines, noobj: true, auto: true, by: "авто: 2 ч без ответа" };
      await db.update("requests", "id=eq." + r.id, { lines: L });
      L = await zkPost(r.id, L, z);
      const { cap, kb } = zkAskView(r.id, L);
      const cap2 = cut(cap + "\n\n📤 <i>Отправлено в группу расходов без объекта (2 ч без ответа). Выберите объект — подпись там исправлю.</i>", 1000);
      const kb2 = { inline_keyboard: kb.inline_keyboard.filter((row) => !row.some((b) => /^zu:/.test(b.callback_data || ""))) };
      for (const p of L.pm || []) { if (!p.msg) continue; try { await tg(p.cap ? "editMessageCaption" : "editMessageText", { chat_id: p.tg, message_id: p.msg, ...(p.cap ? { caption: cap2 } : { text: cap2 }), parse_mode: "HTML", reply_markup: kb2 }); } catch (e) {} }
    }
    return rows.length;
  }
  // ---------- сотрудник сам переслал накладную в «Rasxodlar» и подписал объект («Fahriddin aka - Karimaga») ----------
  // Бот узнаёт накладную (тот же файл или пересылка того же сообщения), закрывает карточки у выбирающих
  // и по подписи находит объект. Не уверен — карточки остаются с кнопками объектов, в группу повторно не шлёт.
  const fuidOf = (m) => (m && m.photo && m.photo.length ? m.photo[m.photo.length - 1].file_unique_id : m && m.document ? m.document.file_unique_id : "") || "";
  const zkFwdDoneText = (L) => (L.obj ? "✅ 🏠 <b>" + esc(L.name || "—") + "</b>" + (L.batch ? " · " + L.batch + "-я поставка" : "") + " — " : "📤 ") + esc(L.supName || "") +
    " · уже в группе расходов (переслал " + esc((L.fwd && L.fwd.by) || "сотрудник") + ")" + (L.fwd && L.fwd.text ? "\n«" + esc(cut(L.fwd.text, 200)) + "»" : "");
  const FWD_SUF = /(gacha|dagi|niki|ning|lari|ga|ka|qa|da|ni|ra)$/;
  const fwdTok = (w) => { let t = String(w).replace(/['ʻʼ`’]/g, "").replace(/kh/g, "h").replace(/x/g, "h").replace(/q/g, "k").replace(/w/g, "v"); if (t.length >= 6) t = t.replace(FWD_SUF, ""); return t; };
  const fwdToks = (s, join = false) => {
    const W = low(C.translit(String(s || "").replace(/['ʻʼ`’]/g, ""))).replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter((w) => w && !ZK_STOP.has(w)); // порядок слов важен
    const out = W.filter((w) => w.length >= 3 && !/^\d+$/.test(w)).map((w) => ({ raw: w, n: fwdTok(w) }));
    // «Bel tepaga» = «Beltepa»: в подписи пробуют и слитые соседние слова
    if (join) for (let i = 0; i + 1 < W.length; i++) { const w = W[i] + W[i + 1]; if (w.length >= 5) out.push({ raw: w, n: fwdTok(w) }); }
    return out;
  };
  const fwdHit = (a, b) => a.n === b.n || (a.n.length >= 4 && b.n.length >= 4 && (a.n.startsWith(b.n.slice(0, Math.max(4, b.n.length - 1))) || b.n.startsWith(a.n.slice(0, Math.max(4, a.n.length - 1)))));
  // объект по подписи: имя объекта (главное), клиент, адрес, мастер; точное совпадение слова — небольшой плюс
  async function zkFwdObject(text, L) {
    const T = fwdToks(text, true);
    if (!T.length) return { pick: null, top: [] };
    const objs = (await db.all("objects")).filter((o) => o.status !== "closed" && o.status !== "cancelled");
    let masters = new Map(); try { masters = new Map((await db.all("masters", "", "id,name")).map((x) => [x.id, x.name])); } catch (e) {}
    // сколько слов подписи покрывает объект (имя, клиент, адрес, мастер) — главное; совпадение с именем объекта — плюс
    const sc = objs.map((o) => {
      const fields = [fwdToks(o.name), fwdToks(o.client), fwdToks(o.address), fwdToks(o.master || masters.get(o.master_id))];
      const all = fields.flat();
      const cov = T.filter((t) => all.some((a) => fwdHit(a, t))).length;
      if (!cov) return { o, v: 0 };
      const nameHit = fields[0].filter((a) => T.some((t) => fwdHit(a, t))).length, exact = fields[0].filter((a) => T.some((t) => a.raw === t.raw)).length;
      let v = cov + 0.8 * nameHit / Math.max(1, fields[0].length) + 0.05 * exact;
      if ((L.cands || []).some((c) => c.obj === o.id)) v += 0.15; // в поставках этого поставщика
      return { o, v };
    }).filter((x) => x.v >= 1).sort((a, b) => b.v - a.v);
    const [a, b] = sc;
    return { pick: a && (!b || a.v - b.v >= 0.35) ? a.o : null, top: sc.slice(0, 5).map((x) => x.o) };
  }
  async function zkFwdBatch(o, L) {
    const c = (L.cands || []).find((x) => x.obj === o.id);
    if (c) return c.batch;
    const bs = C.objBatches(o); const mine = bs.filter((b) => b.items.some((i) => i.supplier_id === L.sup));
    return ((mine.length ? mine : bs).slice(-1)[0] || {}).no || null;
  }
  async function zkFwdApply(row, text) {
    let L = row.lines;
    const r = await zkFwdObject(text, L);
    if (!r.pick && !r.top.length) return L; // «23.000», номер карты и т.п. — не про объект: ждём следующую подпись
    L = { ...L, fwd: { ...L.fwd, text } };
    if (r.pick) {
      L = { ...L, obj: r.pick.id, name: r.pick.name || "", batch: await zkFwdBatch(r.pick, L), by: (L.fwd && L.fwd.by) || "", wait: null };
      if (L.master == null) { try { L.master = await zkMaster(L.obj); } catch (e) {} }
      await db.update("requests", "id=eq." + row.id, { lines: L });
      await zkPmDone(L, zkFwdDoneText(L));
      return L;
    }
    // не уверен: варианты по подписи — первыми; «отправить без объекта» не нужно — накладная уже в группе
    const extra = [];
    for (const o of r.top) { if (!(L.cands || []).some((c) => c.obj === o.id)) extra.push({ obj: o.id, name: o.name || "", batch: await zkFwdBatch(o, L), draft: !C.isLive(o) }); }
    const first = r.top.map((o) => (L.cands || []).find((c) => c.obj === o.id) || extra.find((c) => c.obj === o.id)).filter(Boolean);
    L = { ...L, cands: [...first, ...(L.cands || []).filter((c) => !first.includes(c))].slice(0, 8), guess: -1 };
    await db.update("requests", "id=eq." + row.id, { lines: L });
    const v = zkAskView(row.id, L);
    const cap = cut(zkFwdDoneText(L) + "\nКакой это объект? Выберите — в группу повторно не отправлю.", 1000);
    const kb = { inline_keyboard: v.kb.inline_keyboard.filter((rw) => !rw.some((b) => /^zu:/.test(b.callback_data || ""))) };
    for (const p of L.pm || []) { try { await tg(p.cap ? "editMessageCaption" : "editMessageText", { chat_id: p.tg, message_id: p.msg, ...(p.cap ? { caption: cap } : { text: cap }), parse_mode: "HTML", reply_markup: kb }); } catch (e) {} }
    return L;
  }
  // каждое сообщение группы расходов: пересланная накладная → узнать; подпись следом (10 мин, тот же человек) → объект
  async function zkFwdWatch(msg) {
    const z = await zkCfg();
    if (!z.exp || String(msg.chat && msg.chat.id) !== z.exp || !msg.from || msg.from.is_bot) return;
    const since = new Date(now().getTime() - 3 * 864e5).toISOString();
    const fu = fuidOf(msg);
    if (fu) {
      const og = msg.forward_origin || null, odate = Number((og && og.date) || msg.forward_date || 0);
      const rows = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&order=created_at.desc&limit=200&select=id,lines")).filter((r) => r.lines && (r.lines.kind === "inv" || r.lines.kind === "ret"));
      let row = rows.find((r) => (r.lines.fuid && r.lines.fuid === fu) || (r.lines.jpg && r.lines.jpg.fu === fu));
      if (!row && og && og.type === "chat" && og.chat) row = rows.find((r) => String(r.lines.chat) === String(og.chat.id) && Number(r.lines.msg) === Number(og.message_id));
      if (!row && odate) row = rows.filter((r) => r.lines.md ? Number(r.lines.md) === odate : Math.abs(Date.parse(r.lines.at || 0) / 1000 - odate) <= 120)
        .sort((a, b) => Math.abs(Date.parse(a.lines.at) / 1000 - odate) - Math.abs(Date.parse(b.lines.at) / 1000 - odate))[0];
      if (!row) return;
      const L0 = row.lines;
      if (L0.fwd || L0.skip || L0.done) return;
      const already = !!(L0.obj || L0.retKey || L0.manual || (L0.noobj && !L0.auto));
      let L = { ...L0, fwd: { chat: String(msg.chat.id), msg: msg.message_id, from: String(msg.from.id), by: nameOf(msg.from), at: now().toISOString() } };
      await db.update("requests", "id=eq." + row.id, { lines: L });
      // бот уже отправил её туда сам — помечаем дубль у бота, свою копию убираем
      if (L0.expMsg && L0.exp && String(L0.exp) === String(msg.chat.id) && (L0.auto || L0.noobj)) { try { await tg("deleteMessage", { chat_id: L0.exp, message_id: L0.expMsg }); } catch (e) {} }
      const cap = String(msg.caption || "").trim();
      if (cap && !already) return zkFwdApply({ id: row.id, lines: L }, cap);
      if (!already) await zkPmDone(L, zkFwdDoneText(L) + "\n<i>Объект — подписью следом или кнопкой в сводке.</i>");
      return;
    }
    const text = String(msg.text || "").trim();
    if (!text || text.length > 120 || text.startsWith("/")) return;
    const rid = msg.reply_to_message && msg.reply_to_message.from && msg.reply_to_message.from.is_bot ? msg.reply_to_message.message_id : 0;
    if (rid) {
      const row = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&order=created_at.desc&limit=200&select=id,lines")).find((r) => r.lines && Number(r.lines.expMsg) === Number(rid) && String(r.lines.exp) === z.exp);
      if (!row || row.lines.obj || row.lines.kind !== "inv") return;
      const r = await zkFwdObject(text, row.lines);
      if (!r.pick) return;
      const L = { ...row.lines, obj: r.pick.id, name: r.pick.name || "", batch: await zkFwdBatch(r.pick, row.lines), by: nameOf(msg.from), noobj: false, auto: true, master: null };
      await db.update("requests", "id=eq." + row.id, { lines: L });
      const L2 = await zkPostOrFix(row.id, L, z); // правит подпись того же сообщения
      await zkPmDone(L2, "✅ 🏠 <b>" + esc(L2.name) + "</b>" + (L2.batch ? " · " + L2.batch + "-я поставка" : "") + " — " + esc(L2.supName || "") + " (" + esc(nameOf(msg.from)) + ", ответом в группе)");
      return;
    }
    const ten = new Date(now().getTime() - 10 * 60e3).toISOString();
    const rows = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&order=created_at.desc&limit=200&select=id,lines"))
      .filter((r) => r.lines && r.lines.fwd && r.lines.fwd.from === String(msg.from.id) && r.lines.fwd.at >= ten && !r.lines.fwd.text && !r.lines.obj && !r.lines.skip);
    if (!rows.length) return;
    // подпись — к последней пересланной накладной этого человека
    rows.sort((a, b) => String(b.lines.fwd.at).localeCompare(String(a.lines.fwd.at)));
    return zkFwdApply(rows[0], text);
  }
  // ---------- 18:00 Пн–Сб: сверка накладных дня с группой расходов → отчёт выбирающим в личку (в группу бот сам ничего не шлёт) ----------
  const zkKey = (L) => (L.sup && L.number ? L.sup + "|" + String(L.number).trim().toLowerCase() : "");
  const zkTot = (L) => (L.items || []).reduce((a, x) => a + (Number(x.qty) || 0) * (Number(x.price) || 0), 0) || Number(L.total) || 0;
  const zkLbl = (L) => (L.supName || "?") + (L.number ? " №" + L.number : "") + (zkTot(L) ? " · " + (L.cur === "uzs" ? sum(zkTot(L)) : usd(zkTot(L))) : "");
  // сообщение бота ещё в группе? правка подписи: «not found» — удалено
  async function zkAlive(L) {
    try { await tg("editMessageCaption", { chat_id: L.exp, message_id: L.expMsg, caption: zkCaption(L), parse_mode: "HTML" }); return true; }
    catch (e) { return !/message to edit not found|message not found/i.test(String(e && e.message)); }
  }
  async function zkCheckDay(force = false) {
    const day = tzDate(now()), hm = tzTime(now());
    if (!force && (dowOf(day) === 0 || !isDue(hm, "18:00") || !(await markOnce("zk:check:" + day)))) return null;
    const z = await zkCfg();
    if (!z.exp) return null;
    const since = new Date(day + "T00:00:00+05:00").toISOString();
    const rows = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&order=created_at.asc&limit=300&select=id,created_at,lines"))
      .filter((r) => r.lines && (r.lines.kind === "inv" || r.lines.kind === "ret"));
    if (!rows.length) return { n: 0 };
    const ok = [], gone = [], wait = [], skip = [];
    for (const r of rows) {
      const L = r.lines;
      if (L.skip) skip.push(r);
      else if (L.expMsg && L.exp) ((await zkAlive(L)) ? ok : gone).push(r);
      else if (L.fwd) ok.push(r);
      else if (!L.obj && !(L.manual && L.name) && L.kind !== "ret") wait.push(r);
      else gone.push(r); // объект выбран, а в группе нет
    }
    const byK = new Map();
    ok.forEach((r) => { const k = zkKey(r.lines); if (k) byK.set(k, [...(byK.get(k) || []), r]); });
    const dup = [...byK.values()].filter((a) => a.length > 1);
    const lines = ["🧾 <b>Сверка накладных за " + dt(day) + ": " + rows.length + "</b>",
      "✅ В группе расходов: " + ok.length, "⏳ Ждут объекта: " + wait.length, "❌ Нет в группе (удалены): " + gone.length, "♻️ Дубли в группе: " + dup.length, "➖ Не нужны / заменены: " + skip.length];
    const kb = [];
    if (gone.length) { lines.push("", "<b>Нет в группе:</b>"); gone.forEach((r) => { lines.push("• " + esc(zkLbl(r.lines)) + (r.lines.name ? " · 🏠 " + esc(r.lines.name) : "")); kb.push([{ text: cut("🔁 Отправить снова: " + zkLbl(r.lines), 60), callback_data: "zg:" + r.id }]); }); }
    if (wait.length) { lines.push("", "<b>Ждут объекта:</b>"); wait.forEach((r) => { lines.push("• " + esc(zkLbl(r.lines))); kb.push([{ text: cut("🏠 Выбрать объект: " + zkLbl(r.lines), 60), callback_data: "zq:" + r.id }]); }); }
    if (dup.length) { lines.push("", "<b>Дубли в группе:</b>"); dup.forEach((a) => { const last = a[a.length - 1]; lines.push("• " + esc(zkLbl(last.lines)) + " — " + a.length + " раза"); kb.push([{ text: cut("🧹 Оставить последнюю: " + zkLbl(last.lines), 60), callback_data: "zv:" + last.id }]); }); }
    if (!gone.length && !wait.length && !dup.length) lines.push("", "Всё в порядке ✅");
    const text = cut(lines.join("\n"), 4000), mk = kb.length ? { reply_markup: { inline_keyboard: kb.slice(0, 40) } } : {};
    const st = await zkPinState(), repm = { ...((st && st.lines && st.lines.rep) || {}) };
    for (const m of zkPickers(await people(), z)) {
      const t = String(m.tg);
      if (repm[t]) { try { await tg("deleteMessage", { chat_id: t, message_id: repm[t] }); } catch (e) {} } // вчерашний отчёт — долой
      try { const r = await send(t, text, mk); if (r && r.message_id) repm[t] = r.message_id; } catch (e) {}
    }
    if (st) await db.update("requests", "id=eq." + st.id, { lines: { ...st.lines, rep: repm } });
    return { n: rows.length, ok: ok.length, gone: gone.length, wait: wait.length, dup: dup.length };
  }
  // «🔁 Отправить снова» (из сверки): только с объектом — подтверждение = это нажатие
  async function zkRepost(cq, ans, me, id) {
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) return ans();
    const row = (await db.select("requests", "id=eq." + id + "&mode=eq." + ZK_INV + "&select=id,lines"))[0];
    if (!row || row.lines.skip) return ans("Уже не нужно", true);
    const z = await zkCfg();
    let L = row.lines;
    if (!L.obj && !(L.manual && L.name)) return zkResend(cq, ans, me, id);
    if (L.expMsg && L.exp && (await zkAlive(L))) return ans("Уже в группе расходов", true);
    L = { ...L, expMsg: null, fwd: null, by: L.by || me.name };
    await db.update("requests", "id=eq." + id, { lines: L });
    L = await zkPost(id, L, z);
    return ans(L.expMsg ? "Отправлено в группу расходов" : "Не получилось отправить", true);
  }
  // «🧹 Оставить последнюю» (из сверки): более старые такие же (поставщик + номер) — убрать из группы
  async function zkKeepLast(cq, ans, me, id) {
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) return ans();
    const row = (await db.select("requests", "id=eq." + id + "&mode=eq." + ZK_INV + "&select=id,created_at,lines"))[0];
    if (!row || !zkKey(row.lines)) return ans("Не найдено", true);
    const since = new Date(now().getTime() - 14 * 864e5).toISOString(), k = zkKey(row.lines);
    const old = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&select=id,created_at,lines"))
      .filter((r) => r.id !== row.id && r.lines && !r.lines.skip && zkKey(r.lines) === k && (r.lines.expMsg || r.lines.fwd) && r.created_at <= row.created_at);
    let n = 0, fail = 0;
    for (const r of old) {
      const P = r.lines, w = P.expMsg ? { chat: P.exp, msg: P.expMsg } : { chat: (P.fwd && P.fwd.chat) || (await zkCfg()).exp, msg: P.fwd && P.fwd.msg };
      let okd = !w.msg;
      if (w.msg) { try { await tg("deleteMessage", { chat_id: w.chat, message_id: w.msg }); okd = true; } catch (e) { okd = /not found/i.test(String(e && e.message)); } }
      if (okd) { n++; await db.update("requests", "id=eq." + r.id, { lines: { ...P, skip: "повтор: оставлена последняя (" + me.name + ")" } }); } else fail++;
    }
    return ans(n ? "Убрано старых: " + n + (fail ? ", не смог убрать: " + fail + " — удалите вручную" : "") : fail ? "Не смог убрать — удалите старую вручную" : "Старых в группе нет", true);
  }
  // te_zkfix (пишется вручную в базе): { del: [{chat, msg}], fwd: [{id, by, text}], skip: [{id, why}] } — один раз
  async function zkFixQueue() {
    const rows = await db.select("requests", "mode=eq.te_zkfix&select=id,lines");
    for (const q of rows) {
      await db.del("requests", "id=eq." + q.id);
      const F = q.lines || {};
      for (const d of F.del || []) {
        const own = await db.select("bot_messages", "chat_id=eq." + Number(d.chat) + "&msg_id=eq." + Number(d.msg) + "&select=from_name");
        if (!own.length || own[0].from_name !== "🤖 bot") continue; // только свои сообщения бота
        try { await tg("deleteMessage", { chat_id: d.chat, message_id: d.msg }); } catch (e) { console.error("zkfix del:", e && e.message); }
      }
      for (const f of F.fwd || []) {
        const row = (await db.select("requests", "id=eq." + f.id + "&mode=eq." + ZK_INV + "&select=id,lines"))[0];
        if (!row || row.lines.obj || row.lines.fwd) continue;
        const L = { ...row.lines, noobj: false, auto: false, expMsg: null, fwd: { by: f.by || "сотрудник", at: now().toISOString(), manual: true } };
        await db.update("requests", "id=eq." + row.id, { lines: L });
        if (f.text) await zkFwdApply({ id: row.id, lines: L }, f.text); else await zkPmDone(L, zkFwdDoneText(L));
      }
      if (F.cleanpm) {
        const since = new Date(now().getTime() - 47 * 3600e3).toISOString();
        const rows = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&select=id,lines")).filter((r) => r.lines && Array.isArray(r.lines.pm) && r.lines.pm.length && !zkWaiting(r.lines));
        let n = 0;
        for (const r of rows) for (const p of r.lines.pm) { if (!p.msg) continue; try { await tg("deleteMessage", { chat_id: p.tg, message_id: p.msg }); n++; } catch (e) {} }
        console.log("zkfix cleanpm:", n);
        try { await zkPinUpdate(); } catch (e) { console.error("zk pin:", e && e.message); }
      }
      if (F.check) { try { console.log("zkfix check:", JSON.stringify(await zkCheckDay(true))); } catch (e) { console.error("zkfix check:", e && e.message); } }
      if (F.recap) {
        const since = new Date(now().getTime() - (Number(F.recap.days) || 7) * 864e5).toISOString();
        const rows = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&order=created_at.asc&limit=300&select=id,lines")).filter((r) => r.lines && r.lines.kind !== "ret" && r.lines.obj && r.lines.expMsg && r.lines.exp);
        let done = 0;
        for (const r of rows.slice(0, 40)) {
          let L = r.lines;
          try {
            const o = (await db.select("objects", "id=eq." + L.obj + "&select=*"))[0];
            const b = o && C.objBatches(o).find((x) => x.no === Number(L.batch));
            const its = b ? (b.items || []).filter((i) => i && !i.from_warehouse && (!L.sup || i.supplier_id === L.sup)) : null;
            if (its) L = { ...L, diff: zkDiff(its, L.items || []) };
            const cap = zkCaption(L);
            try { await tg("editMessageCaption", { chat_id: L.exp, message_id: L.expMsg, caption: cap, parse_mode: "HTML" }); }
            catch (e) { if (!/not modified/i.test(String(e && e.message))) { try { await tg("editMessageText", { chat_id: L.exp, message_id: L.expMsg, text: cap, parse_mode: "HTML" }); } catch (e2) {} } }
            await db.update("requests", "id=eq." + r.id, { lines: L });
            done++;
          } catch (e) { console.error("zkfix recap:", e && e.message); }
        }
        console.log("zkfix recap:", done, "of", rows.length);
      }
      for (const g of F.ask || []) {
        const row = (await db.select("requests", "id=eq." + g.id + "&mode=eq." + ZK_INV + "&select=id,lines"))[0];
        if (!row || row.lines.skip || row.lines.obj) continue;
        const L = { ...row.lines, fwd: null, expMsg: null, noobj: false, auto: false, pm: [] };
        await db.update("requests", "id=eq." + row.id, { lines: L });
        await zkAsk(row.id, L, await zkCfg());
      }
      for (const g of F.post || []) { // отправить в группу расходов (с объектом, если он уже выбран; иначе — «без объекта», auto: потом можно выбрать)
        const row = (await db.select("requests", "id=eq." + g.id + "&mode=eq." + ZK_INV + "&select=id,lines"))[0];
        if (!row || row.lines.skip) continue;
        let L = { ...row.lines, fwd: null, expMsg: null, ...(row.lines.obj ? { noobj: false, auto: false } : { noobj: true, auto: true }), by: row.lines.by || "бот" };
        await db.update("requests", "id=eq." + row.id, { lines: L });
        L = await zkPost(row.id, L, await zkCfg());
        await zkPmDone(L, (L.obj ? "✅ 🏠 <b>" + esc(L.name) + "</b> — " : "📤 ") + esc(L.supName || "") + (L.number ? " №" + esc(L.number) : "") + " · отправлено в группу расходов" + (L.obj ? "" : " без объекта — выберите объект ответом в группе"));
      }
      for (const k of F.skip || []) {
        const row = (await db.select("requests", "id=eq." + k.id + "&mode=eq." + ZK_INV + "&select=id,lines"))[0];
        if (!row) continue;
        const L = { ...row.lines, skip: k.why || "дубль", noobj: false, auto: false, expMsg: null };
        await db.update("requests", "id=eq." + row.id, { lines: L });
        await zkPmDone(L, "❌ " + esc(L.supName || "") + (L.number ? " №" + esc(L.number) : "") + " — " + esc(k.why || "дубль"));
      }
    }
  }
  // каждый день в 17:00 — одна сводка «накладные за сегодня без объекта» выбирающим, с кнопками (вместо десятков отдельных карточек).
  // Только накладные этого дня (по Ташкенту) — просьба руководителя 23.12.2026.
  async function zkDigest() {
    const day = tzDate(now()), hm = tzTime(now());
    if (dowOf(day) === 0 || !isDue(hm, "17:00") || !(await markOnce("zk:digest:" + day))) return;
    const since = new Date(day + "T00:00:00+05:00").toISOString();
    const rows = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&order=created_at.asc&limit=300&select=id,created_at,lines"))
      .filter((r) => r.lines && zkWaiting(r.lines) && (!r.lines.noobj || r.lines.auto) && Array.isArray(r.lines.pm) && r.lines.pm.length);
    if (!rows.length) return;
    const tot = (L) => (L.items || []).reduce((a, x) => a + (Number(x.qty) || 0) * (Number(x.price) || 0), 0) || Number(L.total) || 0;
    const line = (r) => tzTime(new Date(r.created_at)) + " · " + (r.lines.supName || "?") + (tot(r.lines) ? " · " + (r.lines.cur === "uzs" ? sum(tot(r.lines)) : usd(tot(r.lines))) : "") + (r.lines.auto ? " · в расходах без объекта" : "") + (r.lines.guess >= 0 ? " · ✅ есть догадка" : "");
    const to = [...new Set(rows.flatMap((r) => r.lines.pm.map((p) => String(p.tg))))];
    const text = "🧾 <b>Накладные за сегодня (" + dt(day) + ") — не внесены в объект: " + rows.length + "</b>\nНажмите — пришлю карточку, выберите объект:\n\n" + rows.slice(0, 40).map((r, k) => (k + 1) + ". " + esc(line(r))).join("\n") + (rows.length > 40 ? "\n… ещё " + (rows.length - 40) : "");
    const kb = { inline_keyboard: rows.slice(0, 30).map((r, k) => [{ text: cut((k + 1) + ". " + line(r), 60), callback_data: "zq:" + r.id }]) };
    for (const t of to) { try { await send(t, text, { reply_markup: kb }); } catch (e) {} }
  }
  // «zq»: прислать карточку накладной ещё раз (из сводки)
  async function zkResend(cq, ans, me, id) {
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) return ans();
    const row = (await db.select("requests", "id=eq." + id + "&mode=eq." + ZK_INV + "&select=id,lines"))[0];
    if (!row) return ans("Не найдено", true);
    if (!zkWaiting(row.lines) || (row.lines.noobj && !row.lines.auto)) return zkAlready(row, ans);
    const L = row.lines, { cap, kb } = zkAskView(row.id, L);
    let r = null;
    try { r = await zkCopy(L, { chat_id: me.tg, caption: cap, parse_mode: "HTML", reply_markup: kb }); } catch (e) { try { r = await send(me.tg, cap, { reply_markup: kb }); } catch (e2) {} }
    if (r && r.message_id) await db.update("requests", "id=eq." + row.id, { lines: { ...L, pm: [...(L.pm || []), { tg: String(me.tg), msg: r.message_id, cap: true }] } });
    return ans();
  }
  // накладная пришла на объект, который ещё «Черновик» / «Согласован» / «Тендер»: в программе долг поставщику не считается — напомнить
  async function zkIdleWarn(L) {
    if (!L.obj || L.kind === "ret") return;
    let o = null;
    try { o = (await db.select("objects", "id=eq." + L.obj + "&select=id,name,status"))[0]; } catch (e) { return; }
    if (!o || C.isLive(o)) return;
    const to = [...new Set([...(L.pm || []).map((p) => String(p.tg)), ...(L.ordBy ? [String(L.ordBy)] : [])])];
    const t = "⚠️ <b>" + esc(o.name || "") + "</b> ещё в статусе «" + esc(C.stById(o.status || "draft").label) + "».\nПришла накладная от " + esc(L.supName || "поставщика") + " — чтобы долг поставщику считался в программе, переведите объект в статус «В процессе» (или дальше).";
    for (const tgId of to) { try { await send(tgId, t, { reply_markup: { inline_keyboard: [[{ text: "🏠 Открыть объект", url: OBJ_URL + o.id }]] } }); } catch (e) {} }
  }
  // каждая накладная: сначала карточка в личный чат тем, кто выбирает объект (не в группу); в расходы — после их ответа
  async function zkAsk(id, L, z) {
    await grpNote(L.chat, L.msg, zkNoteText(L));
    const P = await people(), who = zkPickers(P, z);
    const { cap, kb } = zkAskView(id, L);
    const pm = [];
    for (const m of who) {
      try { const r = await zkCopy(L, { chat_id: m.tg, caption: cap, parse_mode: "HTML", reply_markup: kb }); pm.push({ tg: String(m.tg), msg: r && r.message_id, cap: true }); }
      catch (e) { try { const r = await send(m.tg, cap, { reply_markup: kb }); pm.push({ tg: String(m.tg), msg: r && r.message_id }); } catch (e2) { /* человек ещё не открыл бота */ } }
    }
    if (!pm.length) { await db.update("requests", "id=eq." + id, { lines: L }); return; } // некому выбрать — ждёт (без объекта в группу не шлём)
    await db.update("requests", "id=eq." + id, { lines: { ...L, pm } });
    try { await zkPinUpdate(); } catch (e) { console.error("zk pin:", e && e.message); }
  }
  function zkAskView(id, L) {
    const it = L.items || [];
    const tot = it.reduce((a, x) => a + (Number(x.qty) || 0) * (Number(x.price) || 0), 0) || Number(L.total) || 0;
    const g = L.guess >= 0 ? (L.cands || [])[L.guess] : null;
    const ret = L.kind === "ret";
    const R = L.rep, money = (v) => (L.cur === "uzs" ? sum(v) : usd(v));
    const repTxt = R ? "⚠️ <b>ПОВТОР</b>: №" + esc(L.number) + " уже приходила " + dt(tzDate(new Date(R.at))).slice(0, 5) + " " + tzTime(new Date(R.at)) + (R.obj ? " (🏠 " + esc(R.obj) + ")" : "") +
      (R.same ? " — та же сумма." : " — сумма изменилась: было " + money(R.was) + ", стало " + money(R.now) + ".") +
      (R.sent ? " Старая уже в группе расходов: выберете объект — новая заменит её (в группе останется последняя); не нужна — «❌ Не нужно»." : "") + "\n" : "";
    const cap = ret ? zkRetAskText(L, tot, g) : cut(repTxt + "🧾 <b>Накладная</b> · " + esc(L.supName || "?") + (L.number ? " · №" + esc(L.number) : "") + (tot ? " · " + (L.cur === "uzs" ? sum(tot) : usd(tot)) : "") +
      (g ? "\nБот предполагает: 🏠 <b>" + esc(g.name) + "</b> · " + g.batch + "-я поставка" + (L.why ? " <i>(" + esc(L.why) + ")</i>" : "") : "") + "\n" + ((L.cands || []).length ? "Какой объект? Выберите — потом отправлю в группу расходов." : "Открытых поставок от этого поставщика не найдено."), 1000);
    const kb = { inline_keyboard: [...(L.cands || []).map((c, i) => [{ text: cut((i === L.guess ? "✅ " : ret ? "↩️ " : c.draft ? "📝 " : "🏠 ") + c.name + (ret ? " · " + dt(c.date) + " · " + usd(c.sum) : " · " + c.batch + "-я поставка" + (c.draft ? " (черновик)" : "")), 60), callback_data: "zo:" + id + ":" + i }]),
      [{ text: "✍️ Ввести вручную", callback_data: "zm:" + id }],
      ret ? [{ text: "📤 Отправить без сверки", callback_data: "zu:" + id }, { text: "❌ Не нужно", callback_data: "zn:" + id }] : [{ text: "❌ Не нужно", callback_data: "zn:" + id }]] }; // без объекта в группу не шлём (24.12.2026)
    return { cap, kb };
  }
  // ждущие накладные (14 дней): заново угадать объект (товары + текст + ИИ) и обновить сообщения у выбирающих. ?rezk=1
  async function zkReguess(limit = 4) { // CPU функции ~2 с: по 4 накладные за вызов
    const since = new Date(now().getTime() - 14 * 864e5).toISOString();
    // по частям (ресурсы функции): только ещё не пересчитанные (нет rz), за вызов — limit штук
    const all = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&order=created_at.desc&limit=400&select=id,created_at,lines"))
      .filter((r) => { const L = r.lines || {}; return L.kind === "inv" && !L.obj && !L.skip && !L.noobj && !L.manual && !L.done && !L.retKey && Array.isArray(L.pm) && L.pm.length && !L.rz; });
    const rows = all.slice(0, limit);
    const res = { checked: rows.length, left: all.length - rows.length, guessed: 0, edited: 0 };
    if (!rows.length) return res;
    const pre = { objs: await db.all("objects"), masters: null, ords: await db.select("requests", "mode=eq." + ZK_ORD + "&order=created_at.desc&limit=200&select=lines") };
    try { pre.masters = new Map((await db.all("masters", "", "id,name")).map((x) => [x.id, x.name])); } catch (e) {}
    const m = meterNew();
    try {
      for (const r of rows) {
        const L = r.lines;
        const ctx = await zkContext(L.chat, r.created_at, { buyer: L.buyer }, "");
        const G = await zkGuess(L, L.sup, L.chat, ctx, m, pre);
        const L2 = { ...L, rz: 1, guess: G.guess, why: G.why, cands: G.all.slice(0, 6).map((c) => ({ obj: c.o.id, name: c.o.name || "", batch: c.b.no, draft: !C.isLive(c.o) })) };
        if (G.guess >= 0) res.guessed++;
        await db.update("requests", "id=eq." + r.id, { lines: L2 });
        if (JSON.stringify(L2.cands) === JSON.stringify(L.cands) && L2.guess === L.guess) continue;
        const { cap, kb } = zkAskView(r.id, L2);
        for (const p of L.pm) {
          if (!p.msg) continue;
          try { await tg(p.cap ? "editMessageCaption" : "editMessageText", { chat_id: p.tg, message_id: p.msg, ...(p.cap ? { caption: cap } : { text: cap }), parse_mode: "HTML", reply_markup: kb }); res.edited++; } catch (e) { /* сообщение удалено / не изменилось */ }
        }
      }
    } finally { await spend(m, null); }
    return res;
  }
  // карточка разобрана → убрать её из лички (чтобы чат не захламлялся; всё остаётся в базе). Старше 48 ч Telegram удалить не даёт — тогда правим текст.
  async function zkPmDone(L, text) {
    for (const p of L.pm || []) {
      if (!p.msg) continue;
      try { await tg("deleteMessage", { chat_id: p.tg, message_id: p.msg }); continue; } catch (e) {}
      const q = { chat_id: p.tg, message_id: p.msg, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } };
      try { if (p.cap) await tg("editMessageCaption", { ...q, caption: text }); else await tg("editMessageText", { ...q, text }); } catch (e) {}
    }
    try { await zkPinUpdate(); } catch (e) { console.error("zk pin:", e && e.message); }
  }
  // одно закреплённое сообщение в личке у выбирающих: «⏳ Ждут объекта: N» — бот правит его, а не шлёт новые
  async function zkPinState() {
    const r = (await db.select("requests", "mode=eq.te_zkpin&select=id,lines"))[0];
    if (r) return r;
    return (await db.insert("requests", { mode: "te_zkpin", source: "config", lines: { pins: {}, rep: {} } }))[0];
  }
  async function zkPinUpdate() {
    const z = await zkCfg();
    const since = new Date(now().getTime() - 14 * 864e5).toISOString();
    const rows = (await db.select("requests", "mode=eq." + ZK_INV + "&created_at=gte." + since + "&order=created_at.asc&limit=300&select=id,created_at,lines"))
      .filter((r) => r.lines && zkWaiting(r.lines) && !(r.lines.noobj && !r.lines.auto) && Array.isArray(r.lines.pm) && r.lines.pm.length);
    const when = (r) => { const d = tzDate(new Date(r.created_at)); return (d === tzDate(now()) ? "" : dt(d).slice(0, 5) + " ") + tzTime(new Date(r.created_at)); };
    const text = rows.length
      ? "⏳ <b>Ждут объекта: " + rows.length + "</b>\n" + rows.slice(0, 15).map((r, k) => (k + 1) + ". " + when(r) + " · " + esc(zkLbl(r.lines))).join("\n") + (rows.length > 15 ? "\n… ещё " + (rows.length - 15) : "") + "\n\nКарточки — ниже в чате (нет карточки — нажмите кнопку)."
      : "✅ <b>Все накладные разобраны</b> — объекта никто не ждёт.";
    const kb = { inline_keyboard: rows.slice(0, 8).map((r, k) => [{ text: cut((k + 1) + ". " + zkLbl(r.lines), 60), callback_data: "zq:" + r.id }]) };
    const st = await zkPinState();
    if (!st) return;
    const pins = { ...((st.lines && st.lines.pins) || {}) };
    let changed = false;
    for (const m of zkPickers(await people(), z)) {
      const t = String(m.tg), id = pins[t];
      if (id) {
        try { await tg("editMessageText", { chat_id: t, message_id: id, text, parse_mode: "HTML", reply_markup: kb }); continue; }
        catch (e) { if (/not modified/i.test(String(e && e.message))) continue; }
      }
      try {
        const r = await send(t, text, { reply_markup: kb, disable_notification: true });
        if (r && r.message_id) { pins[t] = r.message_id; changed = true; try { await tg("pinChatMessage", { chat_id: t, message_id: r.message_id, disable_notification: true }); } catch (e) {} }
      } catch (e) {}
    }
    if (changed) await db.update("requests", "id=eq." + st.id, { lines: { ...st.lines, pins } });
  }

  // ---------- прайсы: бот запоминает; «prayslar» в личном чате → себестоимость товаров поставщика ----------
  async function zkPrice(msg, z, supId, j) {
    const items = (Array.isArray(j && j.items) ? j.items : []).map((i) => ({ name: String((i && i.name) || "").replace(/\s+/g, " ").trim().slice(0, 200), code: String((i && i.code) || "").trim().slice(0, 40), unit: unitOf(i && i.unit), price: numv(i && i.price) })).filter((i) => i.name && i.price > 0).slice(0, 8000);
    if (!items.length) return;
    const sups = await db.all("suppliers", "", "id,name");
    const L = { kind: "price", sup: supId || null, supName: (sups.find((s) => s.id === supId) || {}).name || (j && j.supplier) || "", chat: String(msg.chat.id), msg: msg.message_id, file: (msg.document && msg.document.file_name) || "", cur: curOf(j && j.currency, items.map((i) => i.price)), date: /^\d{4}-\d{2}-\d{2}$/.test((j && j.date) || "") ? j.date : tzDate(now()), items, at: now().toISOString() };
    await db.insert("requests", { mode: ZK_INV, source: "price", lines: L });
  }
  async function zkPriceRows() { return db.select("requests", "mode=eq." + ZK_INV + "&source=eq.price&select=id,created_at,lines&order=created_at.desc&limit=10"); }
  function zkPriceListView(rows) {
    if (!rows.length) return { text: "📄 Прайсов пока нет.", reply_markup: { inline_keyboard: [] } };
    const t = (r) => esc(r.lines.supName || "?") + " · " + dt(String(r.lines.date || r.created_at || "").slice(0, 10)) + " · " + (r.lines.items || []).length + " поз." + (r.lines.done ? " ✅" : "");
    return { text: "📄 <b>Прайсы</b>\n" + rows.map((r, i) => (i + 1) + ". " + t(r)).join("\n"), reply_markup: { inline_keyboard: rows.map((r, i) => [{ text: cut((i + 1) + ". " + (r.lines.supName || "?") + " · " + dt(String(r.lines.date || "").slice(0, 10)), 60), callback_data: "zl:" + r.id }]) } };
  }
  async function zkPriceCalc(L) {
    const prods = (await db.all("products", "", "id,code,sku,name,size,unit,cost,supplier_id,status")).filter((p) => p.status !== "archive" && L.sup && p.supplier_id === L.sup);
    const rate = L.cur === "uzs" ? await rateAt(tzDate(now())) : 0;
    if (L.cur === "uzs" && !(rate >= 1000)) return { err: "Курс не найден — введите его командой /kurs." };
    const lat = (t) => C.translit(String(t || ""));
    const f = C.buildMatcher(prods.map((p) => ({ ...p, code: "", sku: "", name: lat(p.name), size: lat(p.size) })));
    const byId = new Map(prods.map((p) => [p.id, p]));
    const bySku = new Map(); prods.forEach((p) => { const k = low(p.sku).trim(); if (k && !bySku.has(k)) bySku.set(k, p); });
    const used = new Set(), ch = [], same = [], fresh = [];
    for (const it of L.items || []) {
      const cost = L.cur === "uzs" ? C.round2(it.price / rate) : C.round2(it.price);
      let p = it.code ? bySku.get(low(it.code).trim()) : null;
      if (p && used.has(p.id)) p = null;
      if (!p) { const r = f(lat(it.name)).filter((x) => !used.has(x.p.id))[0]; if (r && r.score >= C.MATCH_OK) p = byId.get(r.p.id); }
      if (!p) { fresh.push({ ...it, cost }); continue; }
      used.add(p.id);
      const old = Number(p.cost) || 0;
      if (Math.abs(old - cost) > 0.004) ch.push({ p, old, cost, big: old > 0 && Math.abs(cost - old) / old > 0.3 }); else same.push(p);
    }
    return { ch, same, fresh, rate };
  }
  function zkPriceView(row, R) {
    const L = row.lines, small = R.ch.filter((c) => !c.big), big = R.ch.filter((c) => c.big);
    const ex = (c) => "• " + esc(cut(c.p.name + (c.p.size && !String(c.p.name).includes(c.p.size) ? " " + c.p.size : ""), 45)) + ": " + C.fmt2(c.old) + " → <b>" + C.fmt2(c.cost) + "</b> $";
    const T = ["📄 <b>" + esc(L.supName || "?") + "</b> прайс · " + dt(String(L.date || "").slice(0, 10)) + " · " + (L.items || []).length + " поз." + (L.cur === "uzs" && R.rate ? " · курс " + C.fmtDot(R.rate) : ""),
      "🔄 Цена изменится: <b>" + small.length + "</b>", "= Без изменений: " + R.same.length, "🆕 Нет в базе: " + R.fresh.length];
    if (big.length) T.push("⚠️ Разница больше 30%: <b>" + big.length + "</b>", ...big.slice(0, 5).map(ex));
    if (small.length) T.push("", ...small.slice(0, 5).map(ex));
    if (L.done) T.push("", "✅ Внесено (" + esc(L.done) + ")" + (L.res ? ": " + esc(L.res) : ""));
    const kb = [];
    if (!L.done && small.length) kb.push([{ text: "✅ Внести (" + small.length + ")", callback_data: "zk:" + row.id + ":0" }]);
    if (!L.done && big.length) kb.push([{ text: "⚠️ Вместе с большими разницами (" + R.ch.length + ")", callback_data: "zk:" + row.id + ":1" }]);
    if (R.fresh.length) kb.push([{ text: "📄 Новые — в Excel (" + R.fresh.length + ")", callback_data: "zw:" + row.id }]);
    kb.push([{ text: "⬅️ Список", callback_data: "zb:0" }]);
    return { text: cut(T.join("\n"), 4000), reply_markup: { inline_keyboard: kb } };
  }
  async function zkPriceCb(act, id, n2, cq, ans, me) {
    const m = cq.message || {}, chatId = m.chat && m.chat.id;
    const edit = (v) => tg("editMessageText", { chat_id: chatId, message_id: m.message_id, text: v.text, parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    if (!zkCanPrice(me)) return ans("Этот раздел вам не открыт", true);
    if (act === "zb") { await edit(zkPriceListView(await zkPriceRows())); return ans(); }
    const row = /^[0-9a-f-]{36}$/i.test(id || "") ? (await db.select("requests", "id=eq." + id + "&mode=eq." + ZK_INV + "&source=eq.price&select=id,created_at,lines"))[0] : null;
    if (!row) return ans("Не найдено", true);
    let R = await zkPriceCalc(row.lines);
    if (R.err) return ans(R.err, true);
    if (act === "zl") { await edit(zkPriceView(row, R)); return ans(); }
    if (act === "zw") {
      if (!R.fresh.length || !upload) return ans("Новых товаров нет", true);
      await ans("Готовлю Excel…");
      const table = [["Артикул", "Наименование", "Ед. изм.", "Закуп. цена", "Поставщик"], ...R.fresh.map((x) => [x.code || "", x.name, x.unit || "шт", x.cost, row.lines.supName || ""])];
      try {
        const bytes = await C.tableXlsxBytes("Товары", table);
        await upload("sendDocument", { chat_id: chatId, caption: "🆕 " + esc(row.lines.supName || "") + ": новых товаров " + R.fresh.length + " — в программе «Товары → Импорт Excel/CSV»" }, { name: "Новые_товары_" + String(row.lines.supName || "").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40) + "_" + tzDate(now()) + ".xlsx", bytes, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      } catch (e) { console.error("zk xlsx:", e && e.message); return send(chatId, "⚠️ Не удалось подготовить Excel."); }
      return;
    }
    if (act !== "zk") return ans();
    if (row.lines.done) return ans("Уже внесено", true);
    const list = n2 === "1" ? R.ch : R.ch.filter((c) => !c.big);
    if (!list.length) return ans("Нет цен для изменения", true);
    let L = { ...row.lines, done: me.name };
    await db.update("requests", "id=eq." + row.id, { lines: L }); // сразу — от двойного нажатия
    await ans("Вношу…");
    const at = now().toISOString();
    let upd = 0;
    try {
      for (let i = 0; i < list.length; i += 10) { await Promise.all(list.slice(i, i + 10).map((c) => db.update("products", "id=eq." + c.p.id, { cost: c.cost, price_updated: at }))); upd += Math.min(10, list.length - i); }
    } catch (e) { L = { ...L, done: upd ? me.name : null, res: upd ? "себестоимость обновлена: " + upd + " (остановлено с ошибкой)" : "" }; await db.update("requests", "id=eq." + row.id, { lines: L }); return send(chatId, "⚠️ Ошибка после " + upd + " позиций: " + esc(String(e.message || e).slice(0, 150))); }
    L = { ...L, res: "себестоимость обновлена: " + upd + " поз.", doneAt: at };
    await db.update("requests", "id=eq." + row.id, { lines: L });
    const det = list.slice(0, 25).map((c) => c.p.name + " " + C.fmt2(c.old) + " → " + C.fmt2(c.cost)).join("; ");
    try { await db.insert("audit_log", { action: "Прайс поставщика (Telegram)", entity: "products", detail: (L.supName || "") + " · себестоимость обновлена: " + upd + " · " + det + (list.length > 25 ? "…" : ""), user_name: me.name, role: "telegram", ts: at }); } catch (e) {}
    await edit(zkPriceView({ ...row, lines: L }, await zkPriceCalc(L)));
  }

  async function zkCallback(cq, ans) {
    const [act, id, n2] = String(cq.data || "").split(":");
    if (act === "zc" || act === "zd") return zkDriverCb(act, id, n2, cq, ans);
    if (act === "zr" || act === "zs" || act === "zx" || act === "zi") return zkDropKb(cq, ans, act === "zr" ? "" : "Эта кнопка больше не работает");
    const me = await whoAmI(cq.from && cq.from.id);
    if (!me) return ans("Ваш аккаунт не подключён (подключите через Thermo Engineering_bot)", true);
    if (act === "zy") return zkStaffPick(cq, ans, me, id, n2);
    if (act === "zq") return zkResend(cq, ans, me, id);
    if (act === "zg") return zkRepost(cq, ans, me, id);
    if (act === "zv") return zkKeepLast(cq, ans, me, id);
    if (act === "zl" || act === "zk" || act === "zw" || act === "zb") return zkPriceCb(act, id, n2, cq, ans, me);
    if (act !== "zo" && act !== "zn" && act !== "zu" && act !== "zm") return ans();
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) return ans();
    const row = (await db.select("requests", "id=eq." + id + "&mode=eq." + ZK_INV + "&select=id,lines"))[0];
    if (!row) return ans("Не найдено", true);
    let L = row.lines;
    const z = await zkCfg();
    // старая карточка в группе расходов (до изменения): кнопки убираем, объект по заказу
    if (!L.pm) {
      if (!(canAsk(me.acc, "obyekt") && money$(me.acc))) return ans("Этот раздел вам не открыт", true);
      const m = cq.message || {};
      if (L.done || L.skip || L.obj && act === "zo") return zkDropKb(cq, ans, "Уже отмечено");
      if (act === "zn") L = { ...L, skip: me.name };
      else { const oid = (L.cands || [])[Number(n2)]; const ord = typeof oid === "string" ? (await db.select("requests", "id=eq." + oid + "&select=id,lines"))[0] : null; if (!ord) return ans("Не найдено", true); L = { ...L, ord: ord.id, obj: ord.lines.obj, name: ord.lines.name, batch: ord.lines.batch, diff: zkDiff(ord.lines.items, L.items || []) }; L = { ...L, master: await zkMaster(L.obj) }; }
      await db.update("requests", "id=eq." + row.id, { lines: L });
      const cap = zkCaption(L) + (L.skip ? "\n❌ Не нужно (" + esc(L.skip) + ")" : "");
      try { await tg("editMessageCaption", { chat_id: m.chat.id, message_id: m.message_id, caption: cap, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } }); } catch (e) { await tg("editMessageText", { chat_id: m.chat.id, message_id: m.message_id, text: cap, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } }).catch(() => {}); }
      return ans();
    }
    if (!zkCanPick(me, z) && !L.pm.some((p) => p.tg === String(me.tg))) return ans("Этот раздел вам не открыт", true);
    if (L.obj || L.retKey || L.skip || (L.noobj && !L.auto) || L.manual) return zkAlready(row, ans);
    if (!L.img && !L.jpg && cq.message && cq.message.document) L = { ...L, img: zkImg(cq.message) }; // карточка до 28.12.2026: файл берём из неё самой
    if (act === "zm") { // «Qo'lda kiritish»: что человек напишет — то и будет объектом в подписи (без поиска по программе)
      L = { ...L, wait: { tg: String(me.tg), at: now().toISOString() } };
      await db.update("requests", "id=eq." + row.id, { lines: L });
      await ans();
      return send(me.tg, "✍️ <b>" + esc(L.supName || "Накладная") + "</b>" + (L.number ? " · №" + esc(L.number) : "") + "\nНапишите название объекта — с этим текстом отправлю в группу расходов:", { reply_markup: { force_reply: true, input_field_placeholder: "например: Юнусабад, коттедж Каримовой" } });
    }
    if (act === "zu" && L.fwd) return ans("Уже в группе расходов (переслал " + (L.fwd.by || "сотрудник") + ")", true);
    if (act === "zu" && L.kind !== "ret") return ans("Без объекта в группу расходов не отправляется — выберите объект, «✍️ Ввести вручную» или «❌ Не нужно»", true);
    if (act === "zu") { // возврат без сверки
      L = { ...L, noobj: true, by: me.name };
      await db.update("requests", "id=eq." + row.id, { lines: L });
      await ans("Отправлено");
      L = await zkPost(row.id, L, z);
      return zkPmDone(L, "📤 " + esc(L.supName || "") + " — отправлено без объекта (" + esc(me.name) + ")");
    }
    if (act === "zu" && L.auto) return ans("Уже отправлено в расходы без объекта — можно выбрать объект", true);
    if (act === "zn") {
      L = { ...L, skip: me.name };
      await db.update("requests", "id=eq." + row.id, { lines: L });
      await zkPmDone(L, "🧾 " + esc(L.supName || "?") + " — ❌ не нужно (" + esc(me.name) + ")");
      return ans();
    }
    const c = (L.cands || [])[Number(n2)];
    if (!c) return ans("Не найдено", true);
    if (L.kind === "ret") { // возврат: сверяем с выбранным нашим возвратом и — в группу расходов
      L = { ...L, retKey: c.key, name: c.name, retDate: c.date, retObj: c.obj || null, cmp: zkRetCmp(c, L), by: me.name };
      await db.update("requests", "id=eq." + row.id, { lines: L });
      await ans("Отправлено");
      L = await zkPost(row.id, L, z);
      return zkPmDone(L, "↩️ <b>" + esc(L.name) + "</b> · " + dt(L.retDate) + " — " + esc(L.supName || "") + " (" + esc(me.name) + ")\n" + (L.cmp.less ? "⚠️ <b>Посчитано меньше</b>: разница " + usd(L.cmp.diff) : L.cmp.lines.length ? "⚠️ Есть расхождения — смотрите в группе" : "✅ Совпадает с возвратом в программе"));
    }
    const o = (await db.select("objects", "id=eq." + c.obj + "&select=*"))[0];
    const b = o && C.objBatches(o).find((x) => x.no === c.batch);
    const its = b ? (b.items || []).filter((i) => i && !i.from_warehouse && (!L.sup || i.supplier_id === L.sup)) : [];
    L = { ...L, obj: c.obj, name: (o && o.name) || c.name, batch: c.batch, diff: zkDiff(its, L.items || []), by: me.name, noobj: false };
    await db.update("requests", "id=eq." + row.id, { lines: L }); // сразу — чтобы второй не выбрал другое
    await ans("Отправлено");
    L = await zkPostOrFix(row.id, L, z);
    if (L.fwd) return;
    await zkPmDone(L, "✅ 🏠 <b>" + esc(L.name) + "</b> · " + L.batch + "-я поставка — " + esc(L.supName || "") + " (" + esc(me.name) + ")");
  }
  // ручной ввод объекта: текст человека — как есть, без поиска по программе; сразу в группу расходов
  async function zkManual(me, q) {
    const tgId = String(me.tg || "");
    const rows = await db.select("requests", "mode=eq." + ZK_INV + "&order=created_at.desc&limit=40&select=id,lines");
    const hour = now().getTime() - 3600e3;
    const row = rows.find((r) => { const L = r.lines || {}; return (L.kind === "inv" || L.kind === "ret") && L.wait && L.wait.tg === tgId && Date.parse(L.wait.at) > hour && !L.obj && !L.retKey && !L.skip && (!L.noobj || L.auto) && !L.manual; });
    if (!row) return null;
    const name = cut(q.replace(/\s+/g, " ").trim(), 120);
    let L = { ...row.lines, name, manual: true, by: me.name, wait: null, noobj: false };
    await db.update("requests", "id=eq." + row.id, { lines: L }); // сразу — чтобы второй не выбрал другое
    L = await zkPostOrFix(row.id, L, await zkCfg());
    await zkPmDone(L, "✍️ 🏠 <b>" + esc(name) + "</b> — " + esc(L.supName || "") + " (" + esc(me.name) + ", вручную)");
    return send(me.tg, "✅ Отправлено: 🏠 <b>" + esc(name) + "</b>");
  }
  // ---------- заказ поставщикам (yagona bot): поставка → «📤 Zakaz» → группа каждого поставщика; ответы → группа расходов; лист — доставщику ----------
  // кто отправляет заказы: «Zakaz yuboradi» (te_zk.ord — id аккаунтов); не задано — как «Объект выбирает»
  const canOrder = (me, z) => !!me && (Array.isArray(z.ord) && z.ord.length ? z.ord.includes(String(me.user.id)) : zkCanPick(me, z));
  const ordItems = (b) => (b.items || []).filter((i) => i && !i.from_warehouse && !C.isShipped(i));
  const ordRef = (o, no) => String(o.id || "").slice(0, 4).toUpperCase() + "-" + no;
  async function ordLoad(oid, no) {
    const o = /^[0-9a-f-]{36}$/i.test(String(oid || "")) ? (await db.select("objects", "id=eq." + oid + "&select=*"))[0] : null;
    const b = o && C.objBatches(o).find((x) => x.no === Number(no));
    return { o, b };
  }
  async function ordSent(oid, no) { return (await db.select("requests", "mode=eq." + ZK_ORD + "&select=id,lines")).filter((r) => r.lines && r.lines.obj === oid && Number(r.lines.batch) === Number(no)); }
  function ordGroups(b) {
    const by = new Map();
    ordItems(b).forEach((i) => { const k = i.supplier_id || ""; if (!by.has(k)) by.set(k, []); by.get(k).push(i); });
    return by;
  }
  // предпросмотр: кому что уйдёт; без поставщика или без группы — отдельно (их не отправляем)
  async function ordView(oid, no, me) {
    const z = await zkCfg();
    const { o, b } = await ordLoad(oid, no);
    if (!o || !b) return { text: "Объект или поставка не найдены." };
    const sups = await db.all("suppliers", "", "id,name");
    const sn = new Map(sups.map((s) => [s.id, s.name]));
    const groupOf = new Map(Object.entries(z.sup).map(([chat, sid]) => [sid, chat]));
    const sent = new Set((await ordSent(o.id, no)).map((r) => r.lines.sup));
    const by = ordGroups(b);
    if (!by.size) return { text: "🏠 <b>" + esc(o.name || "—") + "</b> · " + no + "-я поставка\nНечего отправлять (всё со склада или уже доставлено)." };
    let go = 0;
    const L = ["📤 <b>Заказ поставщикам</b>", "🏠 <b>" + esc(o.name || "—") + "</b> · " + no + "-я поставка", ""];
    [...by].sort((a, c) => (a[0] ? 0 : 1) - (c[0] ? 0 : 1)).forEach(([sid, its]) => {
      const st = !sid ? "⚠️ поставщик не указан — не отправится" : sent.has(sid) ? "✅ уже отправлено" : groupOf.get(sid) ? "→ в группу" : "⚠️ нет Telegram-группы — не отправится";
      if (sid && !sent.has(sid) && groupOf.get(sid)) go++;
      L.push("<b>" + esc(sid ? sn.get(sid) || "?" : "Без поставщика") + "</b> — " + its.length + " поз. " + st);
      its.slice(0, 15).forEach((i) => L.push("   • " + esc(cut(i.name, 55)) + " — " + C.fmt(Number(i.qty) || 0) + " " + esc(i.unit || "шт")));
      if (its.length > 15) L.push("   …");
    });
    const drv = zkDrivers(await people()).length;
    L.push("", go ? "Отправить? Групп: " + go + "." : "Некуда отправлять.", drv ? "🚚 Лист доставки уйдёт и доставщику." : "⚠️ Доставщик не подключён к Telegram — лист доставки не уйдёт.");
    const kb = go && canOrder(me, z) ? [[{ text: "✅ Отправить", callback_data: "wy:" + o.id + ":" + no }, { text: "❌ Нет", callback_data: "wn:" + o.id + ":" + no }]] : [];
    return { text: cut(L.join("\n"), 4000), reply_markup: { inline_keyboard: kb } };
  }
  async function ordSend(oid, no, me) {
    const z = await zkCfg();
    const { o, b } = await ordLoad(oid, no);
    if (!o || !b) throw new Error("объект или поставка не найдены");
    const [sups, prods, masters] = await Promise.all([db.all("suppliers", "", "*"), db.all("products", "", "id,code,name,brand,supplier_id"), db.all("masters", "", "id,name,phone").catch(() => [])]);
    const pix = C.prodIndex(prods), brandOf = (i) => { const p = C.prodForItemIdx(i, pix); return String((p && p.brand) || "").trim(); };
    const mst = masters.find((x) => x.id === o.master_id);
    const sn = new Map(sups.map((s) => [s.id, s.name])), sById = new Map(sups.map((s) => [s.id, s])), code = new Map(prods.map((p) => [p.id, p.code]));
    const groupOf = new Map(Object.entries(z.sup).map(([chat, sid]) => [sid, chat]));
    const sent = new Set((await ordSent(o.id, no)).map((r) => r.lines.sup));
    const ok = [], miss = [];
    for (const [sid, its] of ordGroups(b)) {
      if (!sid) { miss.push("без поставщика " + its.length + " поз."); continue; }
      if (sent.has(sid)) continue;
      const chat = groupOf.get(sid);
      if (!chat) { miss.push((sn.get(sid) || "?") + " (нет группы)"); continue; }
      const t = ["🛒 Заказ", "",
        ...its.map((i, n) => (n + 1) + ". " + esc(i.name) + (i.size && !String(i.name).includes(i.size) ? " " + esc(i.size) : "") + " — <b>" + C.fmt(Number(i.qty) || 0) + " " + esc(i.unit || "шт") + "</b>" + (code.get(i.product_id) ? " <i>(код " + esc(code.get(i.product_id)) + ")</i>" : "")),
      ].join("\n");
      const lines = { obj: o.id, name: o.name || "", batch: Number(no), sup: sid, supName: sn.get(sid) || "", chat: String(chat), msg: null, items: its.map((i) => ({ id: i.id, product_id: i.product_id || null, name: i.name, qty: Number(i.qty) || 0, unit: i.unit || "шт" })), at: now().toISOString(), by: me.name, byTg: String(me.tg) };
      let row = null;
      try {
        row = (await db.insert("requests", { mode: ZK_ORD, source: "config", lines }))[0];
        // как «Лист доставки» программы — картинкой; не вышло — текстом
        const png = upload ? await OS.ordSheetPng({
          title: "ЛИСТ ДОСТАВКИ: " + (o.name || "") + " · поставка №" + no,
          info: ["Адрес: " + (o.address || "—"), "Клиент: " + (o.client || "—") + (o.phone ? " · тел. " + o.phone : ""), "Мастер: " + ((mst && mst.name) || o.master || "—")],
          section: "ПОСТАВКА №" + no + " от " + dt(String(b.date || "").slice(0, 10) || tzDate(now())), supplier: sn.get(sid) || "",
          rows: its.map((i) => ({ name: i.name + (i.size && !String(i.name).includes(i.size) ? " " + i.size : ""), brand: brandOf(i), qty: Number(i.qty) || 0, unit: i.unit || "шт" })),
        }) : null;
        let r = null;
        if (png) { try { r = await upload("sendPhoto", { chat_id: chat, parse_mode: "HTML", caption: "🛒 Заказ" }, { field: "photo", name: "zakaz.png", bytes: png, mime: "image/png" }); } catch (e) { console.error("ord photo:", e && e.message); } }
        if (!r) r = await send(chat, cut(t, 4000));
        if (row) await db.update("requests", "id=eq." + row.id, { lines: { ...lines, msg: r && r.message_id } });
        await grpSelf(chat, r && r.message_id, t, "text", "");
        ok.push(sn.get(sid) || "?");
      } catch (e) { if (row) { try { await db.del("requests", "id=eq." + row.id); } catch (e2) {} } miss.push((sn.get(sid) || "?") + " (" + String(e.message || e).slice(0, 60) + ")"); }
    }
    // лист доставки: у кого забрать (все поставщики поставки, кроме склада) и куда отвезти; второй раз не создаём
    const drivers = [];
    const had = (await db.select("requests", "mode=eq." + ZK_TASK + "&select=id,lines")).some((r) => r.lines && r.lines.obj === o.id && Number(r.lines.batch) === Number(no));
    if (ok.length && !had) {
      const orders = [...ordGroups(b)].map(([sid, its]) => { const sp = sById.get(sid) || {}; return { sup: sid || null, supName: sp.name || "Поставщик не указан", phone: sp.phone || "", contact: sp.contact || "", items: its.map((i) => ({ id: i.id, name: i.name, qty: Number(i.qty) || 0, unit: i.unit || "шт" })) }; });
      const T = { obj: o.id, name: o.name || "", batch: Number(no), addr: o.address || "", client: o.client || "", phone: o.phone || "", master: [(mst && mst.name) || o.master || "", mst && mst.phone].filter(Boolean).join(", "), ords: orders, drv: null, msgs: [], done: null, by: me.name, byTg: String(me.tg), at: now().toISOString() };
      const trow = (await db.insert("requests", { mode: ZK_TASK, source: "config", lines: T }))[0];
      if (trow) {
        const ds = zkDrivers(await people());
        if (ds.length === 1) T.drv = { user_id: ds[0].user.id, name: ds[0].name, tg: String(ds[0].tg) };
        for (const d of ds) { try { const v = zkTaskView(trow.id, T, d.tg); const r = await send(d.tg, v.text, { reply_markup: v.reply_markup }); T.msgs.push({ tg: String(d.tg), msg: r && r.message_id }); drivers.push(d.name); } catch (e) { /* доставщик ещё не открыл бота */ } }
        await db.update("requests", "id=eq." + trow.id, { lines: T });
      }
    }
    try { await db.insert("audit_log", { action: "Telegram: заказ поставщикам", entity: "object:" + (o.name || ""), detail: "поставка №" + no + " → " + (ok.join(", ") || "—") + (miss.length ? "; не отправлено: " + miss.join(", ") : "") + (drivers.length ? "; доставщик: " + drivers.join(", ") : ""), user_name: me.name, role: "telegram", ts: now().toISOString() }); } catch (e) {}
    return { ok, miss, drivers, had, already: [...sent].map((sid) => sn.get(sid) || "?"), name: o.name || "" };
  }
  // «📤 Заказ поставщикам» из программы: строка zk_order_req (user_id ставит база по сессии) → ordSend от имени этого человека
  async function ordQueue() {
    const since = new Date(now().getTime() - 15 * 60000).toISOString();
    let rows = [];
    try { rows = await db.select("zk_order_req", "status=eq.new&created_at=gte." + since + "&order=created_at.asc&limit=5&select=*"); } catch (e) { return { done: 0, results: [] }; }
    if (!rows.length) return { done: 0, results: [] };
    const z = await zkCfg(), P = await people(), out = [];
    for (const r of rows) {
      try { await db.update("zk_order_req", "id=eq." + r.id + "&status=eq.new", { status: "work" }); } catch (e) { continue; }
      let res;
      try {
        const u = P.users.find((x) => x.id === r.user_id);
        const me = u ? P.all().find((m) => m.user.id === u.id) || { user: u, name: P.nm(u), tg: null, acc: P.accOf(u) } : null;
        if (!me || !canOrder(me, z)) res = { ok: false, error: "Нет права отправлять заказы (Боты → Thermo Engineering_bot → «Заказ поставщикам отправляет»)" };
        else { const x = await ordSend(r.obj, Number(r.batch), me); res = { ok: true, sent: x.ok, miss: x.miss, already: x.already, drivers: x.drivers, had: x.had, name: x.name };
          if (me.tg) { try { await send(me.tg, (x.ok.length ? "✅ <b>Заказ отправлен</b> (из программы)" : "⚠️ <b>Заказ не отправлен</b>") + " · " + esc(x.name) + " · " + r.batch + "-я поставка" + (x.ok.length ? "\n📤 " + x.ok.map(esc).join(", ") : "") + (x.already.length ? "\n(отправлено раньше: " + x.already.map(esc).join(", ") + ")" : "") + (x.miss.length ? "\n⚠️ Не отправлено: " + x.miss.map(esc).join(", ") : "")); } catch (e) {} } }
      } catch (e) { res = { ok: false, error: String((e && e.message) || e).slice(0, 300) }; }
      try { await db.update("zk_order_req", "id=eq." + r.id, { status: res.ok ? "done" : "error", result: res }); } catch (e) { console.error("ordq save:", e && e.message); }
      out.push({ id: r.id, ...res });
    }
    return { done: out.length, results: out };
  }
  async function ordCallback(cq, ans, edit) {
    const me = await whoAmI(cq.from && cq.from.id);
    if (!me) return ans("Ваш аккаунт не подключён", true);
    const [act, oid, no] = String(cq.data || "").split(":");
    const z = await zkCfg();
    if (act === "wz") { const v = await ordView(oid, Number(no), me); await send(cq.message.chat.id, v.text, v.reply_markup ? { reply_markup: v.reply_markup } : {}); return ans(); }
    if (!canOrder(me, z)) return ans("Заказ отправляют только те, кому разрешено", true);
    if (act === "wn") { await edit("❌ Заказ не отправлен."); return ans(); }
    if (act !== "wy") return ans();
    await ans("Отправляю…");
    try { await tg("editMessageReplyMarkup", { chat_id: cq.message.chat.id, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch (e) {}
    try {
      const r = await ordSend(oid, Number(no), me);
      if (!r.ok.length && r.already.length && !r.miss.length) return edit("ℹ️ " + esc(r.name) + " · " + no + "-я поставка — заказ уже отправлен: " + r.already.map(esc).join(", "));
      const dl = r.drivers.length ? "🚚 Лист доставки: " + r.drivers.map(esc).join(", ") : r.had ? "🚚 Лист доставки уже отправлялся" : r.ok.length ? "🚚 Лист доставки никому не ушёл (доставщик не подключён к Telegram)" : "";
      return edit((r.ok.length ? "✅ <b>Заказ отправлен</b>" : "⚠️ <b>Заказ не отправлен</b>") + " · " + esc(r.name) + " · " + no + "-я поставка" + (r.ok.length ? "\n📤 " + r.ok.map(esc).join(", ") : "") + (r.already.length ? "\n(отправлено раньше: " + r.already.map(esc).join(", ") + ")" : "") + (r.miss.length ? "\n⚠️ Не отправлено: " + r.miss.map(esc).join(", ") : "") + (dl ? "\n" + dl : "") + "\nКто: " + esc(me.name));
    } catch (e) { return edit("⚠️ Не отправлено: " + esc(String(e.message || e)).slice(0, 300)); }
  }
  // ---------- заказ, который сотрудник написал в группу поставщика сам (текстом или подписью к файлу) ----------
  // похоже на список товаров → ищем поставку этого поставщика (и черновики): ясно — запоминаем молча; не ясно — спрашиваем автора в личке
  async function zkStaffOrder(msg, z, supId, me) {
    const text = String(msg.text || msg.caption || "").trim();
    if (!text || text.startsWith("/") || !looksList(text)) return;
    const items = parseList(text).filter((i) => /\p{L}{2,}/u.test(i.name)).slice(0, 150);
    if (!items.length) return;
    const chat = String(msg.chat.id);
    const all = (await zkCands(supId, items, "")).filter((c) => c.s >= 0.3);
    if (!all.length) return; // на заказ не похоже (или такой поставки нет) — молчим
    const b0 = all[0], b1 = all[1];
    const sure = b0.s >= 0.5 && (!b1 || b1.s < b0.s * 0.7);
    const sups = await db.all("suppliers", "", "id,name");
    const lines = { obj: sure ? b0.o.id : null, name: sure ? b0.o.name || "" : "", batch: sure ? b0.b.no : null, sup: supId, supName: (sups.find((x) => x.id === supId) || {}).name || "", chat, msg: msg.message_id,
      items: items.map((i) => ({ name: i.name, qty: i.qty, unit: i.unit || "" })), at: now().toISOString(), by: me.name, byTg: String(me.tg), manual: true,
      cands: sure ? [] : all.slice(0, 5).map((c) => ({ obj: c.o.id, name: c.o.name || "", batch: c.b.no, draft: !C.isLive(c.o) })) };
    const row = (await db.insert("requests", { mode: ZK_ORD, source: "config", lines }))[0];
    if (sure || !row) return;
    const kb = [...lines.cands.map((c, i) => [{ text: cut((c.draft ? "📝 " : "🏠 ") + c.name + " · " + c.batch + "-я поставка" + (c.draft ? " (черновик)" : ""), 60), callback_data: "zy:" + row.id + ":" + i }]), [{ text: "❌ Это не заказ", callback_data: "zy:" + row.id + ":x" }]];
    try { await send(me.tg, "🛒 Вы написали заказ в группу <b>" + esc(lines.supName || "поставщика") + "</b> (" + items.length + " поз.).\nДля какого объекта? Если выберете, бот сам привяжет к нему накладную поставщика, когда она придёт.", { reply_markup: { inline_keyboard: kb } }); } catch (e) { /* человек ещё не открыл бота */ }
  }
  // ---------- картинка заказа («Картинка» в программе или вырезка из «Листа доставки»), которую сотрудник сам вставил в группу ----------
  const ZK_SHEET_SYS = "Image posted by our own employee in a supplier's Telegram group. Decide if it is our order sheet: a table headed «№, Наименование, Бренд, Кол-во, Ед.» (sometimes cropped: header lines may be missing) made by our program. It may contain «Заказ № XXXX-N» (4 hex characters 0-9 A-F, dash, number), «ЛИСТ ДОСТАВКИ: <object> · поставка №N», «Поставщик: <name>». Reply with JSON only: {\"order\":true|false,\"code\":\"XXXX-N or empty\",\"supplier\":\"\",\"items\":[{\"name\":\"exactly as printed\",\"qty\":number,\"unit\":\"\"}]}. Supplier invoices (накладная, prices, totals), receipts, photos of goods, screenshots of chats: {\"order\":false}.";
  // true — это наш заказ (запомнили или уже знали); false — что-то другое
  async function zkStaffPhoto(msg, z, supId, me) {
    const src = mediaSource(msg);
    if (!src || src.pdf || msg.forward_origin || msg.forward_date || !file || !ai || src.size > 20e6) return false;
    const st = await aiState(); if (!st.ok) return false;
    const m = meterNew(); let j = null;
    try {
      const f = await file(src.id);
      j = await ai.json({ system: ZK_SHEET_SYS, content: [{ type: "image", source: { type: "base64", media_type: src.mime, data: b64(f.bytes) } }, { type: "text", text: "Картинка." }], maxTokens: 6000, meter: m.fn });
    } catch (e) { console.error("zk sheet photo:", e && e.message); } finally { await spend(m, null); }
    if (!j || !j.order) return false;
    const rows = normItems(j.items);
    if (!rows.length) return false;
    const chat = String(msg.chat.id), objs = (await db.all("objects")).filter(zkObjOk);
    const its = (b, sid) => (b.items || []).filter((i) => i && !i.from_warehouse && i.supplier_id && (!sid || i.supplier_id === sid));
    // напечатано программой — названия и количество обязаны совпасть почти полностью
    const fits = (list) => { const p = zkPairs(rows, list); return p.cov >= 0.9 && p.q >= rows.length * 0.9 && Math.abs(list.length - rows.length) <= Math.max(1, list.length * 0.1); };
    let hit = null, other = null;
    const cm = String(j.code || "").toUpperCase().replace(/\s/g, "").match(/([0-9A-F]{4})-(\d{1,3})$/);
    if (cm) for (const o of objs.filter((x) => String(x.id).slice(0, 4).toUpperCase() === cm[1])) {
      const b = C.objBatches(o).find((x) => x.no === Number(cm[2])); if (!b) continue;
      if (its(b, supId).length && zkPairs(rows, its(b, supId)).cov >= 0.6) { hit = { o, b }; break; }
      const o2 = [...new Set(its(b).map((i) => i.supplier_id))].find((sid) => sid !== supId && fits(its(b, sid)));
      if (o2) other = { o, b, sid: o2 };
    }
    if (!hit && !other) { // кода нет или прочитан с ошибкой: единственная поставка, где всё совпало
      const edge = tzDate(new Date(now().getTime() - 30 * 864e5)), H = [];
      for (const o of objs) for (const b of C.objBatches(o)) { const d = String(b.date || "").slice(0, 10); if (d && d < edge) continue; const l = its(b, supId); if (l.length && fits(l)) H.push({ o, b }); }
      if (H.length === 1) hit = H[0];
    }
    const sups = await db.all("suppliers", "", "id,name"), sn = (id) => (sups.find((x) => x.id === id) || {}).name || "?";
    if (other) { // картинка другого поставщика — предупредить того, кто вставил
      try { await send(me.tg, "⚠️ В группу <b>" + esc(sn(supId)) + "</b> вы отправили заказ поставщика <b>" + esc(sn(other.sid)) + "</b> (🏠 " + esc(other.o.name || "—") + " · " + other.b.no + "-я поставка). Проверьте."); } catch (e) {}
      return true;
    }
    if (!hit) return false;
    const { o, b } = hit, list = its(b, supId);
    const items = list.map((i) => ({ id: i.id, product_id: i.product_id || null, name: i.name, qty: Number(i.qty) || 0, unit: i.unit || "шт" }));
    const had = (await ordSent(o.id, b.no)).find((r) => r.lines.sup === supId && String(r.lines.chat) === chat);
    if (had) { await db.update("requests", "id=eq." + had.id, { lines: { ...had.lines, items, at: now().toISOString(), msgs: [...(had.lines.msgs || []), msg.message_id].slice(-10) } }); return true; }
    await db.insert("requests", { mode: ZK_ORD, source: "config", lines: { obj: o.id, name: o.name || "", batch: b.no, sup: supId, supName: sn(supId), chat, msg: msg.message_id, items, at: now().toISOString(), by: me.name, byTg: String(me.tg), photo: cm ? "code" : "items" } });
    return true;
  }
  async function zkStaffPick(cq, ans, me, id, n2) {
    const row = /^[0-9a-f-]{36}$/i.test(id || "") ? (await db.select("requests", "id=eq." + id + "&mode=eq." + ZK_ORD + "&select=id,lines"))[0] : null;
    const m = cq.message || {};
    const done = (t) => tg("editMessageText", { chat_id: m.chat.id, message_id: m.message_id, text: t, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } }).catch(() => {});
    if (!row) { await done("⌛️ Не найдено."); return ans(); }
    if (n2 === "x") { await db.del("requests", "id=eq." + row.id); await done("❌ Не заказ — не запоминаю."); return ans(); }
    const c = (row.lines.cands || [])[Number(n2)];
    if (!c) return ans("Не найдено", true);
    await db.update("requests", "id=eq." + row.id, { lines: { ...row.lines, obj: c.obj, name: c.name, batch: c.batch, cands: [], pickedBy: me.name } });
    await done("✅ Запомнил: заказ <b>" + esc(row.lines.supName || "") + "</b> → 🏠 <b>" + esc(c.name) + "</b> · " + c.batch + "-я поставка" + (c.draft ? " (черновик)" : "") + "\nКогда придёт накладная, привяжу её к этому объекту.");
    return ans("Сохранено");
  }
  // ответ поставщика текстом (на заказ — reply, или в течение суток после заказа) → только тому, кто заказал (в личку).
  // В группу расходов переписку не шлём — туда идут только накладные (фото/файл) (решение руководителя 23.12.2026).
  // Заказ отправлен из программы человеком без Telegram — тем, кто выбирает объект.
  async function zkReply(msg, z, supId) {
    const text = String(msg.text || msg.caption || "").trim();
    if (!text) return;
    const chat = String(msg.chat.id), rid = msg.reply_to_message && msg.reply_to_message.message_id;
    const rows = (await db.select("requests", "mode=eq." + ZK_ORD + "&order=created_at.desc&limit=200&select=id,lines")).filter((r) => r.lines && String(r.lines.chat) === chat && r.lines.msg && r.lines.obj && !r.lines.photo);
    let ord = rid ? rows.find((r) => Number(r.lines.msg) === Number(rid)) : null;
    if (!ord && !rid) ord = rows.find((r) => Date.parse(r.lines.at || 0) > now().getTime() - 864e5) || null;
    if (!ord) return;
    const L = ord.lines;
    // понятное сообщение: кто, по какому заказу, что написал; сообщения подряд (5 мин) — одним сообщением; кнопка — к переписке в группе
    const sup = String(L.supName || "Поставщик"), who = nameOf(msg.from), nowMs = now().getTime();
    const prev = L.rpm && L.rpm.who === who && nowMs - Date.parse(L.rpm.at || 0) < 5 * 60e3 ? L.rpm : null;
    const texts = [...(prev ? prev.texts : []), cut(text, 1500)].slice(-8);
    const link = /^-100\d+$/.test(chat) ? "https://t.me/c/" + chat.slice(4) + "/" + msg.message_id : "";
    const cap = ["💬 <b>" + esc(sup) + "</b> написал по вашему заказу", "",
      "🏠 Объект: <b>" + esc(L.name || "—") + "</b>", "📦 Поставка №" + L.batch + (L.items && L.items.length ? " · " + L.items.length + " поз." : ""),
      "👤 Пишет: " + esc(who), "", ...texts.map((t) => "<blockquote>" + esc(t) + "</blockquote>"), "",
      "Ответить поставщику — в группе <b>" + esc(sup) + "</b>" + (link ? " (кнопка ниже)." : ".")].join("\n");
    const kb = link ? { inline_keyboard: [[{ text: "↩️ Открыть в группе " + cut(sup, 30), url: link }]] } : undefined;
    let to = L.byTg && L.byTg !== "null" ? [String(L.byTg)] : [];
    if (!to.length) { try { to = (await people()).all().filter((m) => zkCanPick(m, z)).map((m) => m.tg); } catch (e) {} }
    const msgs = {};
    for (const t of [...new Set(to)]) {
      try {
        const pm = prev && prev.msgs && prev.msgs[t];
        if (pm) { try { await tg("editMessageText", { chat_id: t, message_id: pm, text: cut(cap, 4000), parse_mode: "HTML", ...(kb ? { reply_markup: kb } : {}) }); msgs[t] = pm; continue; } catch (e) {} }
        const r = await send(t, cut(cap, 4000), kb ? { reply_markup: kb } : {});
        if (r && r.message_id) msgs[t] = r.message_id;
      } catch (e) { console.error("zk reply:", e && e.message); }
    }
    try { await db.update("requests", "id=eq." + ord.id, { lines: { ...L, replies: (Number(L.replies) || 0) + 1, lastReply: now().toISOString(), rpm: { who, at: now().toISOString(), texts, msgs } } }); } catch (e) {}
  }
  const ZK_HELLO = "📦 <b>Поставки · Thermo Engineering_bot</b>\n\nНакладная, которую поставщик прислал в группу, уходит в группу расходов с названием объекта. Каждая накладная сначала приходит вам сюда: подтвердите или выберите объект — потом отправлю в группу расходов.\nПрайсы запоминаю: напишите <b>прайсы</b>.";
  async function onZakazMessage(msg) {
    const chat = msg.chat || {};
    if (msg.from && msg.from.is_bot) return;
    if (chat.type === "private") {
      const me = await whoAmI(msg.from && msg.from.id);
      if (!me) return send(chat.id, LOCKED);
      if (/^\/?(prays|prayslar|praislar|прайс|прайсы)\b/i.test(String(msg.text || "").trim())) {
        if (!zkCanPrice(me)) return send(chat.id, "🔒 Этот раздел вам не открыт.");
        const v = zkPriceListView(await zkPriceRows());
        return send(chat.id, v.text, { reply_markup: v.reply_markup });
      }
      const q = String(msg.text || "").trim();
      if (q && !q.startsWith("/")) { const w = await zkManual(me, q); if (w) return w; }
      return send(chat.id, ZK_HELLO);
    }
    if (chat.type !== "group" && chat.type !== "supergroup") return;
    if (msg.new_chat_members || msg.left_chat_member) return;
    const z = await zkCfg();
    if (msg.migrate_to_chat_id) return;
    if (!z.groups.some((g) => String(g.id) === String(chat.id) && g.title === (chat.title || ""))) await zkPending(z, chat);
    const sup = z.sup[String(chat.id)];
    if (!sup) return;
    // накладную/заказ написал наш сотрудник (Jamoliddin и др., аккаунт привязан к боту) — это не документ поставщика: не разбираем и никому не шлём
    const staff = msg.from ? await whoAmI(msg.from.id) : null;
    // наш сотрудник сам написал заказ в группу поставщика (не через бота) — запоминаем, для какого объекта: потом накладная узнается
    if (staff) {
      if (msg.photo || msg.document) { try { if (await zkStaffPhoto(msg, z, sup, staff)) return; } catch (e) { console.error("zk staff photo:", e && e.message); } }
      return zkStaffOrder(msg, z, sup, staff);
    }
    if (!(msg.photo || msg.document)) return msg.text ? zkReply(msg, z, sup) : undefined;
    return zkDoc(msg, z, sup);
  }
  // ---------- отдельный бот смет ----------
  const SMETA_HELLO = "📋 <b>Смета · Thermo Engineering_bot</b>\n\nПришлите список товаров — верну смету по ценам из базы и Excel для импорта в программу.\n\n• текст: <code>труба PPR 20 — 50 м, кран 1/2 — 10 шт</code>\n• 📷 фото или PDF (можно рукописный список)\n• 🎙 голосовое сообщение\n\nЕсли укажете поставщика, возьму цены у него: <i>от Water Pro, если нет — Akfa</i>.\nГотовую смету «➕ Добавить в объект» — в существующий объект, «🆕 Новый объект» — создать новый.\n\n🧠 Бот запоминает, какой товар у какого поставщика берут (по объектам в программе и сметам, которые вы подтвердили). Можно задать правило: <code>запомни: труба PPR — Akfa, насос — Wilo</code> · список: /qoidalar";
  async function onSmetaMessage(msg) {
    const chat = msg.chat || {};
    if (chat.type !== "private" || (msg.from && msg.from.is_bot)) return;
    const text = String(msg.text || "").trim();
    const lk = /^\/start(?:@\w+)?\s+L([A-Za-z0-9_-]{16,64})$/.exec(text);
    if (lk) return doLink(msg, lk[1]);
    const me = await whoAmI(msg.from && msg.from.id);
    if (!me) return send(chat.id, "🔒 Чтобы делать сметы, сначала подключите аккаунт к Thermo Engineering_bot (руководитель: <b>Аккаунты → Telegram-бот → Подключить</b>). После этого бот узнает вас сам.");
    if (!canAsk(me.acc, "smeta")) return send(chat.id, "🔒 Сметы вам не открыты (нужен раздел «Товары» в программе).");
    if (msg.photo || msg.document) return mediaSource(msg) ? onDoc(msg, me, "smeta") : send(chat.id, "Пришлите фото (JPG, PNG) или PDF.");
    if (msg.voice || msg.audio) {
      if (!voice || !file) return send(chat.id, "🎙 Распознавание голоса не подключено — напишите текстом.");
      const v = msg.voice || msg.audio;
      if ((Number(v.duration) || 0) > 300) return send(chat.id, "🎙 Пришлите голосовое до 5 минут.");
      typing(chat.id); const m = meterNew();
      try {
        const f = await file(v.file_id);
        const r = await voice.transcribe(f.bytes, { name: msg.audio ? v.file_name || "audio.mp3" : "voice.ogg", mime: v.mime_type || "audio/ogg", sec: Number(v.duration) || 0 });
        m.speech += r.cost || 0; m.sec += r.sec || 0;
        if (!r.text) return send(chat.id, "🎙 Не разобрал — скажите чётче или напишите.");
        await send(chat.id, "🎙 <i>" + esc(cut(r.text, 1500)) + "</i>", { reply_to_message_id: msg.message_id });
        return await smetaFromText({ ...msg, text: r.text }, me, r.text, m);
      } catch (e) { console.error("smeta stt:", e && e.message); return send(chat.id, "⚠️ Не удалось распознать голосовое — напишите текстом."); }
      finally { await spend(m, me); }
    }
    if (!text) return;
    if (/^\/(start|yordam|help)\b/i.test(text)) return send(chat.id, SMETA_HELLO);
    const rq = msg.reply_to_message;
    if (rq && rq.from && rq.from.is_bot && String(rq.text || "").startsWith(OBJ_PICK_MARK)) return actObjSearch(msg, rq, me);
    if (rq && rq.from && rq.from.is_bot && String(rq.text || "").startsWith(NEWOBJ_MARK)) return actNewObj(msg, rq, me);
    if (/^\/(qoidalar|rules)\b/i.test(text)) return rulesList(chat.id, me);
    if (isTeach(text)) return teachRule(msg, me, text);
    return smetaFromText(msg, me, text.replace(/^\/smeta(?:@\w+)?\s*/i, "") || text);
  }

  const looksList = (t) => String(t).split(/\n/).filter((x) => x.trim()).length >= 2 || (/\d/.test(t) && String(t).length >= 8);
  // ---------- davomat: QR (/start K<kod>) → lokatsiya → «keldi» / «ketdi» (src/att.mjs, jadval attendance) ----------
  async function attLoad() { const r = (await db.select("requests", "mode=eq." + A.ATT_MODE + "&select=id,lines"))[0] || null; return { row: r, cfg: A.attCfg(r && r.lines) }; }
  const attTracked = (cfg, me) => !cfg.people.length || cfg.people.includes(String(me.user.id));
  const ATT_KB = { keyboard: [[{ text: "📍 Отправить локацию", request_location: true }]], resize_keyboard: true, one_time_keyboard: true };
  const ATT_OFF = { remove_keyboard: true };
  async function attToday(uid, day) { return db.select(A.ATT_TABLE, "user_id=eq." + uid + "&day=eq." + day + "&ok=eq.true&order=at.asc&select=kind,at"); }
  async function attScan(msg, me, code) {
    const chat = msg.chat.id;
    const { cfg } = await attLoad();
    if (!cfg.code || code !== cfg.code) return send(chat, "⛔️ QR-код устарел. Отсканируйте новый QR-код в офисе.");
    if (!attTracked(cfg, me)) return send(chat, "ℹ️ Вас нет в списке посещаемости. Скажите руководителю.");
    const day = tzDate(now()), list = await attToday(me.user.id, day);
    const dup = attDup(list);
    if (dup) return send(chat, dup);
    const kind = attKind(list);
    try { await db.del("requests", "mode=eq." + A.ATT_PEND + "&lines->>tg=eq." + String(me.tg)); } catch (e) {}
    await db.insert("requests", { mode: A.ATT_PEND, source: "config", lines: { tg: String(me.tg), user_id: me.user.id, kind, exp: new Date(now().getTime() + 10 * 60000).toISOString() } });
    // Mini App tugmasi — lokatsiyani o'zi oladi; pastdagi tugma — zaxira
    await send(chat, (kind === "in" ? "👋 <b>Пришёл</b>" : "🏁 <b>Ушёл</b>") + " — нажмите «📍 Отметиться».", { reply_markup: { inline_keyboard: [[{ text: "📍 Отметиться", web_app: { url: A.ATT_APP_URL + "?k=" + encodeURIComponent(code) } }]] } });
    return send(chat, "Или отправьте локацию кнопкой внизу (в течение 10 минут).", { reply_markup: ATT_KB });
  }
  const attKind = (list) => (!list.length || list[list.length - 1].kind === "out" ? "in" : "out");
  // 10 daqiqa ichida ikkinchi marta — tasodifiy qayta skaner: yangi yozuv qilmaymiz
  const attDup = (list) => { const l = list[list.length - 1]; return l && now().getTime() - Date.parse(l.at) < 10 * 60000 ? "ℹ️ Вы уже отмечены: «" + (l.kind === "in" ? "пришёл" : "ушёл") + "» в " + A.hmOf(A.tkMin(l.at)) + "." : ""; };
  // yozish va javob matni (bot lokatsiyasi ham, Mini App ham)
  async function attRecord(me, cfg, kind, lat, lon, acc, src) {
    const at = now().toISOString(), day = tzDate(now());
    const dist = cfg.office ? A.distM(cfg.office.lat, cfg.office.lon, lat, lon) : null;
    const ok = dist == null || dist <= cfg.office.r;
    await db.insert(A.ATT_TABLE, { user_id: me.user.id, name: me.name, tg: Number(me.tg), day, kind, at, lat, lon, acc, dist, ok, src });
    if (!ok) return { ok: false, kind, dist, text: "Вы в " + C.fmtDot(dist) + " м от офиса. Подойдите к офису и попробуйте снова." };
    const m = A.tkMin(at), S = A.minOf(cfg.start), E = A.minOf(cfg.end);
    let t, sub = "";
    if (kind === "in") { t = "Пришли: " + A.hmOf(m); sub = m > S + cfg.grace ? "Опоздание: " + A.durRu(m - S) : "Вовремя 👍"; }
    else {
      const d = A.attDay(cfg, [...(await attToday(me.user.id, day))]);
      t = "Ушли: " + A.hmOf(m); sub = [d.work ? "Сегодня: " + A.durRu(d.work) : "", m < E ? "Рабочий день до " + cfg.end + " — на " + A.durRu(E - m) + " раньше" : ""].filter(Boolean).join(" · ");
    }
    return { ok: true, kind, time: A.hmOf(m), dist, text: t, sub, noOffice: dist == null };
  }
  // Mini App (public/davomat): Telegram tasdiqlagan foydalanuvchi + lokatsiya → yozuv
  async function attWeb({ tgId, code, lat, lon, acc }) {
    const me = await whoAmI(tgId);
    if (!me) return { ok: false, text: "Ваш Telegram не подключён к программе. Попросите у руководителя ссылку «Подключить»." };
    const { cfg } = await attLoad();
    if (!cfg.code || code !== cfg.code) return { ok: false, text: "QR-код устарел. Отсканируйте новый QR-код в офисе." };
    if (!attTracked(cfg, me)) return { ok: false, text: "Вас нет в списке посещаемости. Скажите руководителю." };
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { ok: false, text: "Локация не получена." };
    const list = await attToday(me.user.id, tzDate(now()));
    const dup = attDup(list);
    if (dup) return { ok: true, dup: true, text: dup.replace(/^ℹ️ /, ""), name: me.name };
    const r = await attRecord(me, cfg, attKind(list), lat, lon, acc, "app");
    try { await db.del("requests", "mode=eq." + A.ATT_PEND + "&lines->>tg=eq." + String(me.tg)); } catch (e) {}
    try { await send(me.tg, (r.ok ? (r.kind === "in" ? "✅ <b>" : "👋 <b>") + esc(r.text) + "</b>" + (r.sub ? "\n" + esc(r.sub) : "") : "❌ " + esc(r.text)), { reply_markup: ATT_OFF }); } catch (e) {}
    return { ...r, name: me.name };
  }
  async function attLocation(msg, me) {
    const chat = msg.chat.id, loc = msg.location;
    const pend = (await db.select("requests", "mode=eq." + A.ATT_PEND + "&select=id,lines")).filter((r) => r.lines && r.lines.tg === String(me.tg));
    const p = pend.find((r) => Date.parse(r.lines.exp || 0) > now().getTime());
    if (!p) return false; // QR skaner qilinmagan — oddiy lokatsiya, davomat emas
    if (msg.forward_origin || msg.forward_from || msg.forward_date) return send(chat, "⛔️ Отправьте локацию кнопкой (пересланную не принимаю).", { reply_markup: ATT_KB });
    const { cfg } = await attLoad();
    const acc = loc.horizontal_accuracy != null ? Number(loc.horizontal_accuracy) : null;
    const r = await attRecord(me, cfg, p.lines.kind, loc.latitude, loc.longitude, acc, "qr");
    if (!r.ok) return send(chat, "❌ " + esc(r.text), { reply_markup: ATT_KB });
    try { await db.del("requests", "id=eq." + p.id); } catch (e) {}
    const dist = r.dist;
    let t = (r.kind === "in" ? "✅ <b>" : "👋 <b>") + esc(r.text) + "</b>" + (r.sub ? "\n" + esc(r.sub) : "");
    if (dist == null) t += "\n\nℹ️ Ofis joyi hali belgilanmagan — rahbar dasturda belgilasin (Боты → Посещаемость).";
    else if (acc == null) t += "\n\nℹ️ Точность локации не пришла — в следующий раз нажмите кнопку «📍 Отправить локацию».";
    await send(chat, t, { reply_markup: ATT_OFF });
    return true;
  }
  const attCanSee = (cfg, me) => (cfg.to.length ? cfg.to.includes(String(me.user.id)) : false) || isFull(me.acc);
  async function attReport(ym, today) {
    const { cfg } = await attLoad();
    const P = await people();
    const recs = await db.select(A.ATT_TABLE, "day=gte." + ym + "-01&day=lte." + A.monthDays(ym).slice(-1)[0] + "&select=user_id,name,day,kind,at,ok,acc,src&order=at.asc");
    const ids = cfg.people.length ? cfg.people : [...new Set([...recs.map((r) => String(r.user_id))])];
    const ppl = ids.map((id) => { const u = P.users.find((x) => x.id === id); const r = recs.find((x) => String(x.user_id) === id); return { id, name: u ? P.nm(u) : (r && r.name) || "?" }; });
    return { cfg, rep: A.attMonth(cfg, recs, ppl, ym, today), P };
  }
  async function attSendReport(chatIds, ym, today, title) {
    const { cfg, rep } = await attReport(ym, today);
    const text = (title ? title + "\n\n" : "") + A.attText(rep, esc);
    let bytes = null;
    if (upload) { try { bytes = await C.tableXlsxBytes("Посещаемость " + ym, A.attTable(rep, cfg)); } catch (e) { console.error("att xlsx:", e && e.message); } }
    for (const c of chatIds) {
      try {
        await send(c, text.length > 4000 ? text.slice(0, 3990) + "\n…" : text);
        if (bytes) await upload("sendDocument", { chat_id: c, caption: "📊 Посещаемость " + ym + " — Excel" }, { name: "Посещаемость_" + ym + ".xlsx", bytes, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      } catch (e) { /* bot to'xtatilgan */ }
    }
  }
  // shaxsiy chat: QR, lokatsiya, /davomat — boshqa narsa bo'lsa false
  async function attPrivate(msg) {
    const text = String(msg.text || "").trim();
    const qr = /^\/start(?:@\w+)?\s+K([A-Za-z0-9]{6,32})$/.exec(text);
    const isCmd = /^\/(davomat|davomad)(?:@\w+)?(?:\s+(\d{4}-\d{2}))?$/i.exec(text);
    if (!qr && !msg.location && !isCmd) return false;
    const me = await whoAmI(msg.from && msg.from.id);
    if (!me) { if (qr) { await send(msg.chat.id, LOCKED); return true; } return false; }
    if (qr) { await attScan(msg, me, qr[1]); return true; }
    if (msg.location) return attLocation(msg, me);
    const { cfg } = await attLoad();
    if (!attCanSee(cfg, me)) { await send(msg.chat.id, "🔒 Этот раздел вам не открыт."); return true; }
    const day = tzDate(now()), ym = isCmd[2] || day.slice(0, 7);
    await attSendReport([msg.chat.id], ym, ym === day.slice(0, 7) ? day : null, ym === day.slice(0, 7) ? "Текущий месяц (по сегодня)" : "");
    return true;
  }
  // cron: oy boshida o'tgan oy hisoboti; ish oxiridan 30 daqiqa keyin — «ketish belgilanmagan» eslatmasi
  async function attTick() {
    const { row, cfg } = await attLoad();
    if (!row) return;
    const day = tzDate(now()), hm = tzTime(now());
    if (cfg.rep.on && day.slice(8) === "01" && isDue(hm, cfg.rep.time) && (await markOnce("att:month:" + day.slice(0, 7)))) {
      const P = await people();
      const list = P.all().filter((m) => attCanSee(cfg, m)).map((m) => m.tg);
      const ym = A.prevMonth(day.slice(0, 7));
      if (list.length) await attSendReport(list, ym, null, "📅 <b>Итоги месяца</b>");
    }
    const due = A.hmOf(A.minOf(cfg.end) + 30);
    if (cfg.days.includes(dowOf(day)) && isDue(hm, due) && (await markOnce("att:open:" + day))) {
      const recs = await db.select(A.ATT_TABLE, "day=eq." + day + "&ok=eq.true&select=user_id,tg,kind,at&order=at.asc");
      const last = new Map(); recs.forEach((r) => last.set(String(r.user_id), r));
      for (const r of last.values()) if (r.kind === "in" && r.tg) { try { await send(r.tg, "⏰ Сегодня не отмечен ваш уход. Уходя, отсканируйте QR-код в офисе."); } catch (e) {} }
    }
  }
  async function unifiedPrivate(msg) {
    const text = String(msg.text || "").trim();
    if (!text) return false;
    const me = await whoAmI(msg.from && msg.from.id);
    if (!me) return false;
    const rq = msg.reply_to_message, rt = rq && rq.from && rq.from.is_bot ? String(rq.text || rq.caption || "") : "";
    if (/^\/?(prays|prayslar|praislar|прайс|прайсы)$/i.test(text)) {
      if (!zkCanPrice(me)) { await send(msg.chat.id, "🔒 Этот раздел вам не открыт."); return true; }
      const v = zkPriceListView(await zkPriceRows());
      await send(msg.chat.id, v.text, { reply_markup: v.reply_markup }); return true;
    }
    if (rt.startsWith("✍️") && !text.startsWith("/")) { const w = await zkManual(me, text); if (w) return true; }
    if (isTeach(text) && !text.startsWith("/")) { await teachRule(msg, me, text); return true; }
    // usta ro'yxati (forward qilingan) — darhol smeta: tovarlar bazadan, postavshik — eslab qolinganidan
    const fwd = msg.forward_origin || msg.forward_from || msg.forward_sender_name || msg.forward_from_chat;
    if (fwd && !text.startsWith("/") && canAsk(me.acc, "smeta") && looksList(text)) { await smetaFromText(msg, me, text); return true; }
    return false;
  }
  async function onMessage(msg) {
    if (smeta) return onSmetaMessage(msg);
    if (zakaz) return onZakazMessage(msg);
    const chat = msg.chat || {};
    if (unified) {
      if (chat.type === "group" || chat.type === "supergroup") {
        const z = await zkCfg();
        if (z.sup[String(chat.id)]) return onZakazMessage(msg);
        if (!msg.migrate_to_chat_id && String(chat.id) !== z.exp && !isAllowed(await cfg(), chat.id) && !z.groups.some((g) => String(g.id) === String(chat.id) && g.title === (chat.title || ""))) await zkPending(z, chat);
      } else if (chat.type === "private" && !(msg.from && msg.from.is_bot)) {
        if (await attPrivate(msg)) return;
        if (await unifiedPrivate(msg)) return;
      }
    }
    // личный чат: голосовые — распознаём; фото / PDF — только с подписью «/smeta», «/nakladnoy» (или ответом на вопрос бота)
    if (chat.type === "private" && !(msg.from && msg.from.is_bot)) {
      if (msg.voice || msg.audio || msg.video_note) { const me = await whoAmI(msg.from && msg.from.id); return me ? onVoice(msg, me) : send(chat.id, LOCKED); }
      if (msg.document && /\.json$/i.test(String(msg.document.file_name || ""))) { const me = await whoAmI(msg.from && msg.from.id); return me ? onExport(msg, me) : send(chat.id, LOCKED); }
      if (msg.document && /^messages\d*\.html?$/i.test(String(msg.document.file_name || ""))) return send(chat.id, "Это HTML-экспорт. Telegram Desktop → Export chat history → внизу выберите <b>Format: Machine-readable JSON</b> и пришлите файл <code>result.json</code>.");
      if (msg.photo || msg.document) {
        const kind = mediaKind(msg); // «/smeta», «/nakladnoy» или ответ на вопрос бота; иначе ИИ сам поймёт, что на фото
        const me = await whoAmI(msg.from && msg.from.id);
        return me ? onDoc(msg, me, kind) : send(chat.id, LOCKED);
      }
    }
    // фото, файлы, видео, голосовые — бот не читает и не отвечает (даже если есть подпись)
    if (msg.photo || msg.document || msg.video || msg.animation || msg.voice || msg.audio || msg.video_note || msg.sticker) return;
    const text = String(msg.text || "").trim();
    // обычные сообщения (без «/» в начале) бот не читает
    const sl = parseSlash(text);
    const cmd = sl && sl.cmd, money = sl && sl.money;
    if (cmd && cmd.name === "id") return send(chat.id, "ID: <code>" + esc(chat.id) + "</code>", { reply_to_message_id: msg.message_id });
    // личный чат с ботом: вопросы и заметки — только тем, чей Telegram подключён к аккаунту программы
    if (chat.type === "private") {
      if (msg.from && msg.from.is_bot) return;
      const lk = /^\/start(?:@\w+)?\s+L([A-Za-z0-9_-]{16,64})$/.exec(text);
      if (lk) return doLink(msg, lk[1]);
      const me = await whoAmI(msg.from && msg.from.id);
      if (!me) return text ? send(chat.id, LOCKED) : undefined;
      if (!text) return;
      if (!text.startsWith("/")) return handleText(msg, me);
      const pc = parseCommand(text); // в личном чате «/smeta … 1 500» — команда, а не расход
      if (!pc) return send(chat.id, money ? "Расход / приход пишется в рабочей группе: <code>/taksi 50 000</code>" : "Выберите вопрос 👇", { reply_markup: qkb(me.acc) });
      if (/^\/start\b/i.test(text)) return send(chat.id, "Выберите вопрос 👇", { reply_markup: qkb(me.acc) });
      if (pc.name === "yordam") return send(chat.id, HELP, { reply_markup: qkb(me.acc) });
      if (!canAsk(me.acc, pc.name)) return send(chat.id, "🔒 Этот раздел вам не открыт.", { reply_markup: qkb(me.acc) });
      return runCommand(chat.id, msg, pc, me);
    }
    if (chat.type !== "group" && chat.type !== "supergroup") return;
    if (msg.migrate_to_chat_id) return migrate(await cfg(), chat.id, msg.migrate_to_chat_id);
    if (msg.new_chat_members || msg.left_chat_member) return; // добавление бота — в my_chat_member
    if (!text || msg.from && msg.from.is_bot) return;
    // «/» siz xabar: javob yo'q, lekin summa bo'lsa — eslab qoladi («/tekshir» — kiritilmaganlarni topish uchun)
    if (!text.startsWith("/")) { if (moneyLike(text)) { const cfq = await cfg(); if (isAllowed(cfq, chat.id)) await queueAdd(chat, msg, text); } return; }
    let money2 = money;
    if (!cmd && !money2 && ai && text.startsWith("/") && hasWords(slashText(text)) && slashText(text).length > 3) {
      const cf0 = await cfg();
      if (isAllowed(cf0, chat.id) && (await aiState()).ok) {
        const m0 = meterNew();
        try { money2 = await aiMoney(text, m0); } catch (e) { money2 = null; }
        await spend(m0, null);
        if (money2) { try { await db.insert("audit_log", { action: LOG_MODE, entity: "tgai:" + chat.id + ":" + msg.message_id, detail: JSON.stringify(money2), user_name: "Telegram-бот", role: "telegram", ts: now().toISOString() }); } catch (e) { money2 = null; } }
      }
    }
    if (!cmd && !money2) return;
    const cf = await cfg();
    if (!isAllowed(cf, chat.id)) {
      if (await addPending(cf, chat)) return send(chat.id, NOT_ALLOWED);
      return;
    }
    // в группе вопросы не отвечаем — только в личном чате с ботом (касса и долги не видны всей группе)
    if (cmd) {
      if (cmd.name === "yordam") return send(chat.id, HELP, { reply_to_message_id: msg.message_id });
      const me = await botMe();
      return send(chat.id, "🔒 Вопросы задавайте боту в личном чате" + (me ? ": @" + esc(me) : "") + ".", { reply_to_message_id: msg.message_id, ...(me ? { reply_markup: { inline_keyboard: [[{ text: "Написать боту", url: "https://t.me/" + me }]] } } : {}) });
    }
    await queueAdd(chat, msg, text);
    const rate = money2.cur === "uzs" ? money2.rate || (await lastRate()) : 0;
    const v = view(money2, money2.dir, money2.cat, rate, nameOf(msg.from));
    return send(chat.id, v.text, { reply_to_message_id: msg.message_id, reply_markup: v.reply_markup });
  }

  async function onCallback(cq) {
    const m = cq.message || {}, chat = m.chat || {};
    const ans = (text, alert) => tg("answerCallbackQuery", { callback_query_id: cq.id, text: text || "", show_alert: !!alert }).catch(() => {});
    const edit = (text, reply_markup) => tg("editMessageText", { chat_id: chat.id, message_id: m.message_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(reply_markup ? { reply_markup } : {}) });
    if (chat.type === "private") return privCallback(cq, ans, edit);
    const cf = await cfg();
    if (!isAllowed(cf, chat.id)) return ans("Эта группа не разрешена", true);
    const who = nameOf(cq.from);
    const [act, a1, a2] = String(cq.data || "").split(":");
    if (act === "undo") return undo(cq, a1, who, ans, edit);
    const orig = m.reply_to_message;
    if (!orig) { await edit("⚠️ Исходное сообщение удалено — не внесено."); return ans(); }
    const sl = parseSlash(orig.text || "");
    let p = sl && sl.money;
    if (!p) { try { const r = (await db.select("audit_log", "action=eq." + LOG_MODE + "&entity=eq." + encodeURIComponent("tgai:" + chat.id + ":" + orig.message_id) + "&select=detail&limit=1"))[0]; p = r ? JSON.parse(r.detail) : null; } catch (e) { p = null; } }
    if (!p) { await edit("⚠️ В исходном сообщении нет суммы — не внесено."); return ans(); }
    const author = nameOf(orig.from);
    const rate = p.cur === "uzs" ? p.rate || (await lastRate()) : 0;
    const d = a1 === "i" ? "i" : "e", c = Number(a2) || 0;
    if (act === "no") { await edit("❌ Не внесено · " + esc(who)); return ans(); }
    if (act === "dir") { const nd = d === "i" ? "e" : "i"; const v = view(p, nd, guessCat(slashText(orig.text), nd), rate, author); await edit(v.text, v.reply_markup); return ans(); }
    if (act === "cat") { await tg("editMessageReplyMarkup", { chat_id: chat.id, message_id: m.message_id, reply_markup: catKeyboard(d, c) }); return ans("Выберите категорию"); }
    if (act === "setc") { const v = view(p, d, c, rate, author); await edit(v.text, v.reply_markup); return ans(); }
    if (act !== "ok") return ans();
    // уже внесено (кнопку нажали дважды / двое одновременно)?
    const key = "tg:" + chat.id + ":" + orig.message_id;
    const done = await db.select("audit_log", "action=eq." + LOG_MODE + "&entity=eq." + encodeURIComponent(key) + "&select=detail&limit=1");
    if (done.length) { await ans("Уже внесено", true); return; }
    const pl = plan(p, d, c, rate);
    if (!(pl.usdAmt > 0)) return ans("Курс не найден — добавьте в сообщение «kurs 12 600»", true);
    const type = d === "i" ? "company_income" : "company_expense";
    // нажал человек, подключённый к аккаунту программы, — операция от имени его аккаунта
    const meC = await whoAmI(cq.from && cq.from.id);
    const actor = meC ? meC.name : author;
    const note = slashText(orig.text).replace(/\s+/g, " ").trim().slice(0, 200) + " (Telegram: " + author + ")";
    const row = { type, object_id: null, category: pl.cat, size: pl.cat, ...C.payPatch(pl.pay, type, false), op_date: tgDate(orig.date), note, user: actor, user_name: actor };
    let op;
    try { op = (await db.insert("finance_ops", row))[0]; }
    catch (e) { await ans("Ошибка: не записано в программу", true); await send(chat.id, "⚠️ Не записано в программу: " + esc(e.message).slice(0, 300), { reply_to_message_id: orig.message_id }); return; }
    const amt = (p.cur === "uzs" ? sum(p.v) + " (" + usd(pl.usdAmt) + ")" : usd(p.v));
    const ts = now().toISOString();
    try {
      await db.insert("audit_log", [
        { action: d === "i" ? "Telegram: приход" : "Telegram: расход", entity: "company:" + pl.cat, detail: amt.replace(/so'm/g, "сум") + " · " + note + " · подтвердил " + who, user_name: meC ? meC.name : "Telegram: " + who, role: "telegram", ts },
        { action: LOG_MODE, entity: key, detail: (op && op.id) || "", user_name: "Telegram: " + who, role: "telegram", ts },
      ]);
    } catch (e) { /* журнал не обязателен для операции */ }
    await edit((d === "i" ? "✅ <b>Приход внесён</b>" : "✅ <b>Расход внесён</b>") + " · " + esc(pl.cat) + "\n" + amt + " · " + METHOD_UZ[p.method] + " · " + dt(row.op_date) + "\nКто: " + esc(author) + " · подтвердил: " + esc(who),
      op && op.id ? { inline_keyboard: [[{ text: "↩️ Отменить", callback_data: "undo:" + op.id }]] } : undefined);
    return ans("Kiritildi");
  }
  async function undo(cq, opId, who, ans, edit) {
    if (!/^[0-9a-f-]{36}$/i.test(opId || "")) return ans();
    const rows = await db.select("finance_ops", "id=eq." + opId + "&select=id,created_at,type,amount,category,note");
    const op = rows[0];
    if (!op) { await edit("↩️ Отменено (операции в программе нет) · " + esc(who)); return ans(); }
    if (now().getTime() - Date.parse(op.created_at || 0) > 3 * 864e5) return ans("Старше 3 дней — удалите в программе", true);
    await db.del("finance_ops", "id=eq." + opId);
    try { await db.insert("audit_log", { action: "Telegram: отменено", entity: "company:" + (op.category || ""), detail: C.fmt(op.amount) + " $ · " + (op.note || "") + " · отменил " + who, user_name: "Telegram: " + who, role: "telegram", ts: now().toISOString() }); } catch (e) {}
    await edit("↩️ <b>Отменено</b> · " + esc(who) + "\n<s>" + esc(op.note || "") + "</s>");
    return ans("Отменено");
  }

  // ---------- ответы на вопросы (тот же расчёт, что в программе) ----------
  async function loadData(need) {
    const out = {};
    const jobs = [];
    if (need.includes("objects")) jobs.push(db.all("objects").then((r) => { out.objects = r; }));
    if (need.includes("finance_ops")) jobs.push(db.all("finance_ops").then((r) => { out.finance_ops = r.map(C.normFinOp); }));
    if (need.includes("suppliers")) jobs.push(db.all("suppliers").then((r) => { out.suppliers = r; }));
    if (need.includes("masters")) jobs.push(db.all("masters").then((r) => { out.masters = r; }));
    if (need.includes("wh_moves")) jobs.push(db.all("wh_moves").then((r) => { out.wh_moves = r; }));
    if (need.includes("notes")) jobs.push(db.all("requests", "mode=eq.te_note").then((r) => { out.notes = r; }));
    await Promise.all(jobs);
    return out;
  }
  async function kassa(day) { return (await kassaState(day)).text; }
  async function kassaState(day) {
    const data = await loadData(["objects", "finance_ops", "suppliers", "masters", "notes"]);
    const ops = data.finance_ops;
    const notes = (data.notes || []).filter((r) => r.lines && r.lines.kassa && r.lines.kassa.date);
    const upd = (r) => String(r.lines.updated_at || r.created_at || "");
    const prev = notes.filter((r) => r.lines.kassa.date < day).sort((a, b) => b.lines.kassa.date.localeCompare(a.lines.kassa.date) || upd(b).localeCompare(upd(a)))[0];
    const same = notes.filter((r) => r.lines.kassa.date === day).sort((a, b) => upd(b).localeCompare(upd(a)))[0];
    const saved = same && same.lines.kassa;
    let chain = null;
    if (prev) {
      const pk = prev.lines.kassa, from = addDays(pk.date, 1), to = addDays(day, -1);
      const c0 = {}; C.KASSA_KEYS.forEach((k) => { c0[k] = Number(pk.close && pk.close[k]) || 0; });
      chain = from <= to ? C.kassaBal(c0, C.kassaOps(data, ops, from, to).filter((r) => r.def), []) : C.kassaBal(c0, [], []);
    }
    const zero = {}; C.KASSA_KEYS.forEach((k) => { zero[k] = 0; });
    const open = saved && saved.open && (saved.openManual || !chain) ? saved.open : chain || zero;
    const pick = (saved && saved.pick) || {};
    const sys = C.kassaOps(data, ops, day).map((r) => ({ ...r, on: Object.prototype.hasOwnProperty.call(pick, r.id) ? !!pick[r.id] : r.def }));
    const rep = C.kassaText({ open, sys, manual: (saved && saved.manual) || [], conv: (saved && saved.conv) || [] });
    const head = "🧾 <b>Касса " + dt(day) + "</b>" + (saved ? " (отчёт из программы, " + esc(same.lines.author || "") + ")" : prev ? " (остаток — из отчёта за " + dt(prev.lines.kassa.date) + ")" : " (прошлого отчёта нет — остаток с 0)");
    return { text: head + "\n\n" + esc(rep.text), rep, open, pick, saved, notes };
  }
  // «🧾 Kassani yopish»: отчёт кассы в «Заметки» этого человека — как «Касса в заметки» в программе
  async function closeKassa(day, me) {
    const st = await kassaState(day);
    const mine = st.notes.filter((r) => r.lines.kassa.date === day && r.lines.user_id === me.user.id).sort((a, b) => String(b.lines.updated_at || "").localeCompare(String(a.lines.updated_at || "")))[0];
    const sv = st.saved || {};
    const lines = { title: "Касса " + dt(day), text: st.rep.text, color: "#3ddc7d", pinned: false, shared: mine ? !!mine.lines.shared : false, user_id: me.user.id, author: me.name, updated_at: now().toISOString(),
      kassa: { date: day, open: st.open, openManual: !!sv.openManual, close: st.rep.close, conv: sv.conv || [], pick: st.pick, manual: sv.manual || [] } };
    if (mine) await db.update("requests", "id=eq." + mine.id, { lines: { ...mine.lines, ...lines, color: mine.lines.color || lines.color, pinned: !!mine.lines.pinned } });
    else await db.insert("requests", { mode: "te_note", source: "note", lines });
    return !!mine;
  }
  const kcKb = (day) => ({ inline_keyboard: [[{ text: "🧾 Закрыть кассу", callback_data: "kc:" + day }]] });
  async function today(day) {
    const data = await loadData(["objects", "finance_ops", "suppliers", "masters"]);
    const list = C.kassaOps(data, data.finance_ops, day);
    if (!list.length) return "📅 <b>" + dt(day) + "</b>: прихода-расхода нет.";
    const tot = {};
    const line = (r) => { const k = r.dir + r.bucket; tot[k] = (tot[k] || 0) + r.amt; return (r.dir === "in" ? "➕ " : "➖ ") + C.fmtDot(r.amt) + (r.bucket === "usd" || r.bucket === "cardUsd" ? " $" : " сум") + (r.bucket === "card" || r.bucket === "cardUsd" ? (r.transfer ? " (перечисл.)" : " (карта)") : "") + " — " + esc(r.label); };
    const ins = list.filter((r) => r.dir === "in").map(line), outs = list.filter((r) => r.dir !== "in").map(line);
    const tl = (dir) => ["uzs", "usd", "card", "cardUsd"].filter((b) => tot[dir + b]).map((b) => C.fmtDot(tot[dir + b]) + (b === "usd" || b === "cardUsd" ? " $" : " сум") + (b.startsWith("card") ? " (карта/перечисл.)" : "")).join(", ") || "0";
    return ["📅 <b>" + dt(day) + "</b>", "", "<b>Приход:</b> " + tl("in"), ...ins, "", "<b>Расход:</b> " + tl("out"), ...outs].join("\n");
  }
  async function debts(q) {
    const data = await loadData(["objects", "finance_ops"]);
    const rows = data.objects.filter((o) => C.isLive(o)).map((o) => ({ o, f: C.calcObject(o, data.finance_ops) }))
      .filter((r) => (q ? hitAll(hay([r.o.name, r.o.client, r.o.phone, r.o.master, r.o.address]), q) : r.f.clientDebt > 0.004))
      .sort((a, b) => b.f.clientDebt - a.f.clientDebt);
    if (!rows.length) return q ? "По «" + esc(q) + "» объект не найден." : "✅ Долгов клиентов нет.";
    const total = rows.reduce((a, r) => a + Math.max(0, r.f.clientDebt), 0);
    const list = rows.slice(0, 20).map((r, i) => (i + 1) + ". " + esc(r.o.name) + (r.o.client ? " (" + esc(r.o.client) + ")" : "") + " — " + (r.f.clientDebt > 0.004 ? "<b>" + usd(r.f.clientDebt) + "</b>" : r.f.clientDebt < -0.004 ? "переплата " + usd(-r.f.clientDebt) : "долга нет"));
    const text = ["💳 <b>Долги клиентов</b>" + (q ? " · «" + esc(q) + "»" : "") + ": <b>" + usd(total) + "</b>", "", ...list, rows.length > 20 ? "… ещё " + (rows.length - 20) : ""].filter((x) => x !== "").join("\n");
    // «📤» — готовый текст клиенту о долге
    const kb = rows.filter((r) => r.f.clientDebt > 0.004).slice(0, 8).map((r) => [{ text: cut("📤 " + (r.o.name || "—") + " — " + usd(r.f.clientDebt), 60), callback_data: "mx:" + r.o.id }]);
    return kb.length ? { text, reply_markup: { inline_keyboard: kb } } : text;
  }
  async function supDebts(q) {
    const data = await loadData(["objects", "finance_ops", "suppliers", "wh_moves"]);
    const rows = data.suppliers.filter((s) => !q || hitAll(hay([s.name]), q)).map((s) => ({ s, st: C.supplierStats(s, data.objects, data.finance_ops, data.wh_moves) }))
      .filter((r) => q || r.st.debt > 0.004).sort((a, b) => b.st.balance - a.st.balance);
    if (!rows.length) return q ? "По «" + esc(q) + "» поставщик не найден." : "✅ Долгов поставщикам нет.";
    const total = rows.reduce((a, r) => a + r.st.debt, 0);
    return ["🚚 <b>Долги поставщикам</b>" + (q ? " · «" + esc(q) + "»" : "") + ": <b>" + usd(total) + "</b>", "",
      ...rows.slice(0, 20).map((r, i) => (i + 1) + ". " + esc(r.s.name) + " — " + (r.st.balance > 0.004 ? "<b>" + usd(r.st.balance) + "</b>" : r.st.balance < -0.004 ? "аванс " + usd(-r.st.balance) : "долга нет"))].join("\n");
  }
  // ---------- объекты: список кнопками → карточка → оплаты / материалы ----------
  const cut = (t, n) => { t = String(t || ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
  function objList(data, q) {
    const list = q ? data.objects.filter((o) => hitAll(hay([o.name, o.client, o.phone, o.master, o.address]), q))
      : data.objects.filter((o) => C.isLive(o)).sort((a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || "")));
    const top = list.slice(0, 10);
    const text = q ? (top.length ? "🔍 «" + esc(q) + "»: " + list.length + (list.length > 10 ? " (первые 10)" : "") : "🔍 По «" + esc(q) + "» объект не найден.")
      : top.length ? "🏠 <b>Объекты</b> — последние изменённые" : "Активных объектов нет.";
    const kb = top.map((o) => [{ text: cut((o.name || "—") + (o.client ? " · " + o.client : ""), 60), callback_data: "o:" + o.id }]);
    kb.push([{ text: "🔍 Поиск", callback_data: "oq" }].concat(q ? [{ text: "🏠 Последние", callback_data: "ol" }] : []));
    return { text, reply_markup: { inline_keyboard: kb } };
  }
  const money$ = (acc) => !!acc && acc.base !== "driver"; // доставщик — без сумм
  function objCard(o, data, acc) {
    const st = C.stById(o.status);
    const mName = o.master || (((data.masters || []).find((m) => m.id === o.master_id) || {}).name || "");
    const lines = ["🏠 <b>" + esc(o.name || "—") + "</b> · " + esc(st.label),
      "Клиент: " + esc([o.client, o.phone].filter(Boolean).join(", ") || "—") + (mName ? "\nМастер: " + esc(mName) : "") + (o.address ? "\nАдрес: " + esc(o.address) : "")];
    if (money$(acc)) {
      const f = C.calcObject(o, data.finance_ops);
      lines.push("", "Сумма: <b>" + usd(f.saleNet) + "</b>", "Оплачено: " + usd(f.paidClient), f.clientDebt > 0.004 ? "<b>Долг: " + usd(f.clientDebt) + "</b>" : f.clientDebt < -0.004 ? "Переплата: " + usd(-f.clientDebt) : "Долга нет");
      if (!C.isLive(o)) lines.push("<i>(не учитывается)</i>");
    }
    const kb = [[...(money$(acc) ? [{ text: "💳 Оплаты", callback_data: "op:" + o.id }] : []), { text: "📦 Материалы", callback_data: "om:" + o.id }]];
    if (money$(acc)) {
      const f = C.calcObject(o, data.finance_ops);
      kb.push([{ text: "➕ Добавить оплату", callback_data: "pa:" + o.id }, { text: "📄 Excel", callback_data: "ox:" + o.id }]);
      if (f.clientDebt > 0.004) kb.push([{ text: "📤 Сообщение клиенту", callback_data: "mx:" + o.id }]);
    }
    kb.push([{ text: "⬅️ Назад", callback_data: "ol" }]);
    return { text: lines.join("\n"), reply_markup: { inline_keyboard: kb } };
  }
  const back = (id) => ({ inline_keyboard: [[{ text: "⬅️ К объекту", callback_data: "o:" + id }, { text: "🏠 Список", callback_data: "ol" }]] });
  function objPays(o, data) {
    const ops = data.finance_ops.filter((x) => x.object_id === o.id && ["client_payment", "return", "discount"].includes(x.type))
      .sort((a, b) => String(a.op_date || a.created_at || "").localeCompare(String(b.op_date || b.created_at || "")));
    const lines = ops.slice(-30).map((x) => "• " + dt(String(x.op_date || x.created_at || "").slice(0, 10)) + " · " + esc(C.opName(x)) + " · <b>" + usd(Number(x.amount) || 0) + "</b>" + (x.reason ? " <i>" + esc(cut(x.reason, 50)) + "</i>" : ""));
    return { text: "💳 <b>" + esc(o.name || "—") + "</b> — оплаты\n\n" + (lines.length ? (ops.length > 30 ? "… ранее ещё " + (ops.length - 30) + "\n" : "") + lines.join("\n") : "Оплат нет."), reply_markup: back(o.id) };
  }
  function objMats(o, acc) {
    const items = (Array.isArray(o.items) ? o.items : []).filter((i) => i && i.name);
    const by = new Map();
    items.forEach((i) => { const k = Number(i.batch_no) || 1; if (!by.has(k)) by.set(k, []); by.get(k).push(i); });
    const out = ["📦 <b>" + esc(o.name || "—") + "</b> — материалы"];
    [...by.keys()].sort((a, b) => a - b).forEach((k) => {
      const list = by.get(k), d0 = list.map((i) => i.batch_date).filter(Boolean).sort()[0];
      out.push("", "<b>" + k + "-я поставка</b>" + (d0 ? " · " + dt(String(d0).slice(0, 10)) : ""));
      list.forEach((i) => out.push("• " + esc(cut(i.name, 70)) + " — " + C.fmt(Number(i.qty) || 0) + " " + esc(i.unit || "шт") + (money$(acc) && Number(i.price) ? " · " + usd((Number(i.price) || 0) * (Number(i.qty) || 0)) : "")));
    });
    if (!items.length) out.push("", "Материалов нет.");
    let text = out.join("\n"); if (text.length > 3900) text = text.slice(0, 3890) + "\n…";
    return { text, reply_markup: back(o.id) };
  }
  // ---------- цены и склад ----------
  async function prices(q, acc) {
    const [prods, sups, wh] = await Promise.all([db.all("products", "", "id,name,brand,size,unit,cost,price,supplier_id,status"), db.all("suppliers", "", "id,name"), db.all("warehouse", "", "id,product_id,qty")]);
    const sn = new Map(sups.map((x) => [x.id, x.name]));
    const wq = new Map(); wh.forEach((w) => { if (w.product_id && Number(w.qty) > 0) wq.set(w.product_id, (wq.get(w.product_id) || 0) + Number(w.qty)); });
    const fin = acc.base === "boss" || !!(acc.perms && acc.perms.fin);
    const val = (p) => (fin ? Number(p.cost) || 0 : C.retailOf(p));
    const list = prods.filter((p) => p.status !== "archive" && hitAll(hay([p.name, p.brand, p.size, sn.get(p.supplier_id)]), q))
      .sort((a, b) => (val(a) > 0 ? 0 : 1) - (val(b) > 0 ? 0 : 1) || val(a) - val(b));
    if (!list.length) return "💲 По «" + esc(q) + "» товар не найден.";
    return ["💲 <b>«" + esc(q) + "»</b> — " + (fin ? "закупочная цена" : "цена продажи") + ", от дешёвых:", "",
      ...list.slice(0, 10).map((p, i) => (i + 1) + ". " + esc(cut(p.name, 80)) + " — " + esc(sn.get(p.supplier_id) || "—") + " · <b>" + (val(p) > 0 ? usd(val(p)) : "цены нет") + "</b>" + (wq.get(p.id) ? " · 📦 на складе: " + C.fmt(wq.get(p.id)) : "")),
      list.length > 10 ? "\n… ещё " + (list.length - 10) + " — уточните запрос" : ""].filter((x) => x !== "").join("\n");
  }
  async function stock(q) {
    const [wh, sups] = await Promise.all([db.all("warehouse", "", "id,name,qty,unit,supplier_id,product_id"), db.all("suppliers", "", "id,name")]);
    const sn = new Map(sups.map((x) => [x.id, x.name]));
    const list = wh.filter((w) => Number(w.qty) > 0 && hitAll(hay([w.name, sn.get(w.supplier_id)]), q)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (!list.length) return "📦 «" + esc(q) + "» — на складе нет.";
    return ["📦 <b>Sklad Thermo · «" + esc(q) + "»</b>", "", ...list.slice(0, 25).map((w) => "• " + esc(cut(w.name, 80)) + " — <b>" + C.fmt(Number(w.qty)) + " " + esc(w.unit || "шт") + "</b>" + (sn.get(w.supplier_id) ? " · " + esc(sn.get(w.supplier_id)) : "")), list.length > 25 ? "\n… ещё " + (list.length - 25) : ""].filter((x) => x !== "").join("\n");
  }
  // вопросы, на которые бот просит дописать слово (ответ на его сообщение — поиск)
  const ask = (chatId, pr) => send(chatId, pr.mark + ": " + pr.hint, { reply_markup: { force_reply: true, input_field_placeholder: pr.ph } });
  async function runCommand(chatId, msg, cmd, me) {
    const day = tzDate(now());
    const acc = me && me.acc;
    let text;
    try {
      if (cmd.name === "yordam") text = HELP;
      else if (cmd.name === "kassa") { const d0 = parseDay(cmd.arg, day); return send(chatId, cut(await kassa(d0), 4000), { reply_to_message_id: msg.message_id, reply_markup: kcKb(d0) }); }
      else if (cmd.name === "bugun") text = await today(parseDay(cmd.arg, day));
      else if (cmd.name === "qarz") { const r = await debts(cmd.arg); if (typeof r !== "string") return send(chatId, cut(r.text, 4000), { reply_to_message_id: msg.message_id, reply_markup: r.reply_markup }); text = r; }
      else if (cmd.name === "postavshik") text = await supDebts(cmd.arg);
      else if (cmd.name === "obyekt") { const v = objList(await loadData(["objects"]), cmd.arg); return send(chatId, v.text, { reply_markup: v.reply_markup }); }
      else if (cmd.name === "dostavka") { const v = delivList(await loadData(["objects"])); return send(chatId, v.text, { reply_markup: v.reply_markup }); }
      else if (cmd.name === "eslat") return remind(chatId, msg, cmd.arg, me);
      else if (cmd.name === "q") { if (!cmd.arg) return ask(chatId, PROMPTS.find((x) => x.name === "q")); const v = await search(cmd.arg, acc); return send(chatId, cut(v.text, 4000), { reply_to_message_id: msg.message_id, ...(v.reply_markup ? { reply_markup: v.reply_markup } : {}) }); }
      else if (cmd.name === "hafta" || cmd.name === "oy") text = await period(cmd.name, acc);
      else if (cmd.name === "kurs") text = await kurs(cmd.arg, me);
      else if (!SM && ["smeta", "qoida", "eslab"].includes(cmd.name)) text = "📋 Сметы, правила и память поставщиков — в отдельном боте: " + SMETA_BOT;
      else if (cmd.name === "smeta") {
        if (!cmd.arg) return send(chatId, SMETA_MARK + " пришлите список — текстом, фото или PDF.\nЕсли укажете поставщика, посчитаю по нему (например: <i>от Water Pro</i>).", { reply_markup: { force_reply: true, input_field_placeholder: "труба PPR 20 — 50 м, кран 1/2 — 10 шт…" } });
        return smetaFromText(msg, me, cmd.arg);
      }
      else if (cmd.name === "nakladnoy") {
        if (!canNak(acc)) return send(chatId, "🔒 Этот раздел вам не открыт.");
        return send(chatId, NAK_MARK + " пришлите фото накладной или PDF ответом на это сообщение.", { reply_markup: { force_reply: true, input_field_placeholder: "фото или PDF" } });
      }
      else if (cmd.name === "tekshir") { try { return await reconcile(chatId, me, parseDay(cmd.arg, addDays(day, -30)), null); } catch (e) { text = "⚠️ Не удалось сверить: " + esc(String(e.message || e)).slice(0, 200); } }
      else if (cmd.name === "qoida") return rulesList(chatId, me);
      else if (cmd.name === "eslab") { if (!cmd.arg) return send(chatId, "Например: <code>/eslab труба PPR — Akfa, насос — Wilo</code>"); return teachRule(msg, me, cmd.arg); }
      else if (cmd.name === "yangi") { await memClear(chatId); text = "🧹 Разговор начат заново — прошлое забыто."; }
      else if (cmd.name === "ovoz") {
        if (!voice || !voice.tts) text = "🔇 Голосовые ответы не подключены.";
        else { const on = await memVoice(chatId, me); text = on ? "🔊 Теперь ответы будут приходить и голосом. Выключить: /ovoz" : "🔇 Голосовые ответы выключены — голосом отвечу только на ваше голосовое. Включить: /ovoz"; }
      }
      else if (cmd.name === "narx" || cmd.name === "sklad") {
        if (!cmd.arg) return ask(chatId, PROMPTS.find((x) => x.name === cmd.name));
        text = cmd.name === "narx" ? await prices(cmd.arg, acc) : await stock(cmd.arg);
      }
      else return;
    } catch (e) { text = "⚠️ Не удалось посчитать: " + esc(String(e.message || e)).slice(0, 300); }
    if (text.length > 4000) text = text.slice(0, 3990) + "\n…";
    return send(chatId, text, { reply_to_message_id: msg.message_id });
  }
  // ---------- оплата клиента из бота ----------
  const PAY_M = ["usd", "uzs", "card", "transfer"];
  const PAY_UZ = { usd: "наличные $", uzs: "наличные сум", card: "карта", transfer: "перечисление" };
  const OBJ_URL = "https://thermo-ai-os.vercel.app/#o=";
  const payMethodOf = (text, cur) => { const h = guessMethod(text); return h === "card" ? "card" : h === "transfer" ? "transfer" : cur === "uzs" ? "uzs" : "usd"; };
  async function payView(o, text, mi, rate0) {
    const a = findAmount(text); if (!a) return null;
    const m = PAY_M[mi] || "usd";
    const cur = m === "usd" ? "usd" : m === "uzs" ? "uzs" : a.cur;
    const rate = cur === "uzs" ? findRate(text) || rate0 || (await lastRate()) : 0;
    const usdAmt = cur === "usd" ? C.round2(a.v) : rate >= 1000 ? C.round2(a.v / rate) : 0;
    const t = ["💳 <b>Оплата</b> · " + esc(o.name || "—") + (o.client ? " (" + esc(o.client) + ")" : ""),
      "<b>" + (cur === "uzs" ? sum(a.v) : usd(a.v)) + "</b>" + (cur === "uzs" ? (usdAmt ? " ≈ " + usd(usdAmt) + " (курс " + C.fmtDot(rate) + ")" : " · ⚠️ курс не найден") : "") + " · " + PAY_UZ[m],
      usdAmt ? "Внести?" : "Напишите заново с курсом: <code>… kurs 12 600</code>"].join("\n");
    const kb = usdAmt ? [[{ text: "✅ Внести", callback_data: "pk:" + o.id + ":" + mi }, { text: "❌ Нет", callback_data: "px" }], [{ text: "🔁 Способ: " + PAY_UZ[PAY_M[(mi + 1) % 4]], callback_data: "pm:" + o.id + ":" + ((mi + 1) % 4) }]] : [[{ text: "❌ Нет", callback_data: "px" }]];
    return { text: t, reply_markup: { inline_keyboard: kb }, a, cur, rate, usdAmt, m };
  }
  async function payReply(msg, rq, me) {
    const link = (rq.entities || []).map((e) => e.url || "").find((u) => u.startsWith(OBJ_URL));
    const id = link && link.slice(OBJ_URL.length);
    const data = await loadData(["objects"]);
    const o = id && data.objects.find((x) => x.id === id);
    if (!o) return send(msg.chat.id, "Объект не найден.");
    const a = findAmount(msg.text);
    if (!a) return send(msg.chat.id, "Сумма не найдена. Например: <code>500$</code>, <code>1 200 000 сум карта</code>", { reply_to_message_id: msg.message_id });
    const v = await payView(o, msg.text, PAY_M.indexOf(payMethodOf(msg.text, a.cur)));
    return send(msg.chat.id, v.text, { reply_to_message_id: msg.message_id, reply_markup: v.reply_markup });
  }
  async function payDo(cq, me, oid, mi, ans, edit) {
    const m = cq.message, orig = m.reply_to_message;
    if (!orig || !orig.text) { await edit("⚠️ Исходное сообщение удалено — не внесено."); return ans(); }
    const key = "tgpay:" + m.chat.id + ":" + orig.message_id;
    const done = await db.select("audit_log", "action=eq." + LOG_MODE + "&entity=eq." + encodeURIComponent(key) + "&select=detail&limit=1");
    if (done.length) return ans("Уже внесено", true);
    const o = (await db.select("objects", "id=eq." + oid + "&select=id,name,client,status"))[0];
    if (!o) { await edit("Объект не найден (удалён)."); return ans(); }
    const v = await payView(o, orig.text, mi);
    if (!v || !(v.usdAmt > 0)) return ans("Сумма или курс не найдены", true);
    const pay = { method: v.m, cur: v.cur, usd: v.cur === "usd" ? v.a.v : "", uzs: v.cur === "uzs" ? v.a.v : "", rate: v.cur === "uzs" ? v.rate : "" };
    const row = { type: "client_payment", object_id: o.id, ...C.payPatch(pay, "client_payment", false), op_date: tzDate(now()), note: "Telegram", user: me.name, user_name: me.name };
    let op;
    try { op = (await db.insert("finance_ops", row))[0]; } catch (e) { return ans("Ошибка: " + String(e.message || e).slice(0, 150), true); }
    const amt = v.cur === "uzs" ? sum(v.a.v) + " (" + usd(v.usdAmt) + ")" : usd(v.a.v);
    const ts = now().toISOString();
    try { await db.insert("audit_log", [{ action: "Telegram: оплата клиента", entity: "object:" + (o.name || ""), detail: amt.replace(/so'm/g, "сум") + " · " + PAY_UZ[v.m] + " · " + me.name, user_name: me.name, role: "telegram", ts }, { action: LOG_MODE, entity: key, detail: (op && op.id) || "", user_name: me.name, role: "telegram", ts }]); } catch (e) {}
    await edit("✅ <b>Оплата внесена</b> · " + esc(o.name || "") + "\n" + amt + " · " + PAY_UZ[v.m] + " · " + dt(row.op_date) + "\nВнёс: " + esc(me.name),
      { inline_keyboard: [[...(op && op.id ? [{ text: "↩️ Отменить", callback_data: "undo:" + op.id }] : []), { text: "⬅️ К объекту", callback_data: "o:" + o.id }]] });
    return ans("Kiritildi");
  }
  // ---------- готовый текст клиенту о долге ----------
  async function clientMsg(o, data) {
    const f = C.calcObject(o, data.finance_ops);
    if (!(f.clientDebt > 0.004)) return null;
    const rate = await lastRate();
    return ["Здравствуйте" + (o.client ? ", " + esc(o.client) : "") + "!", "", "Неоплаченный остаток по объекту «" + esc(o.name || "") + "»: <b>" + usd(f.clientDebt) + "</b>" + (rate >= 1000 ? " (≈ " + sum(Math.round(f.clientDebt * rate / 1000) * 1000) + ")" : "") + ".", "", "С уважением, Thermo Engineering"].join("\n");
  }
  // ---------- доставка ----------
  const pendingItems = (o) => (Array.isArray(o.items) ? o.items : []).filter((i) => i && !i.from_warehouse && !C.isShipped(i));
  function delivList(data) {
    const list = data.objects.filter((o) => C.isLive(o) && o.status !== "closed" && pendingItems(o).length)
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""))).slice(0, 20);
    return { text: list.length ? "🚚 <b>Нужно доставить</b>: объектов — " + list.length : "✅ Всё доставлено.",
      reply_markup: { inline_keyboard: list.map((o) => [{ text: cut((o.name || "—") + " · " + pendingItems(o).length + " поз." + (o.address ? " · " + o.address : ""), 60), callback_data: "dv:" + o.id }]) } };
  }
  function delivCard(o, data) {
    const m = (data.masters || []).find((x) => x.id === o.master_id);
    const pend = pendingItems(o), batches = C.objBatches(o);
    const sn = new Map((data.suppliers || []).map((x) => [x.id, x.name]));
    const lines = ["🚚 <b>" + esc(o.name || "—") + "</b>", "Адрес: " + esc(o.address || "—"), "Клиент: " + esc([o.client, o.phone].filter(Boolean).join(", ") || "—"),
      "Мастер: " + esc([(m && m.name) || o.master, m && m.phone].filter(Boolean).join(", ") || "—")];
    const kb = [];
    const withPend = batches.filter((b) => b.items.some((i) => pend.includes(i)));
    withPend.forEach((b) => {
      lines.push("", "📦 <b>" + b.no + "-я поставка</b>" + (b.date ? " · " + dt(String(b.date).slice(0, 10)) : ""));
      const g = new Map(); b.items.filter((i) => pend.includes(i)).forEach((i) => { const k = sn.get(i.supplier_id) || "—"; if (!g.has(k)) g.set(k, []); g.get(k).push(i); });
      g.forEach((items, k) => { lines.push("<i>" + esc(k) + "</i>"); items.forEach((i) => lines.push("• " + esc(cut(i.name, 70)) + " — <b>" + C.fmt(Number(i.qty) || 0) + " " + esc(i.unit || "шт") + "</b>")); });
      if (withPend.length > 1) kb.push([{ text: "✅ " + b.no + "-я поставка доставлена", callback_data: "ds:" + o.id + ":" + b.no }]);
    });
    if (!pend.length) lines.push("", "✅ Всё доставлено.");
    else kb.push([{ text: "✅ Всё доставлено (" + pend.length + ")", callback_data: "ds:" + o.id + ":0" }]);
    kb.push([{ text: "⬅️ Список", callback_data: "dl" }]);
    let text = lines.join("\n"); if (text.length > 3900) text = text.slice(0, 3890) + "\n…";
    return { text, reply_markup: { inline_keyboard: kb } };
  }
  async function delivDo(o, no, me) {
    const fresh = (await db.select("objects", "id=eq." + o.id + "&select=id,name,items"))[0];
    if (!fresh) return 0;
    const day = tzDate(now());
    const inBatch = (i) => !no || (Number(i.batch_no) || 1) === no;
    let n = 0;
    const items = (Array.isArray(fresh.items) ? fresh.items : []).map((i) => { if (i && !i.from_warehouse && !C.isShipped(i) && inBatch(i)) { n++; return { ...i, shipped: true, shipped_date: day }; } return i; });
    if (!n) return 0;
    await db.update("objects", "id=eq." + o.id, { items });
    try { await db.insert("audit_log", { action: "Товар отгружен (доставщик)", entity: "object:" + (fresh.name || ""), detail: "позиций: " + n + ", дата: " + dt(day) + " · Telegram", user_name: me.name, role: "telegram", ts: now().toISOString() }); } catch (e) {}
    return n;
  }
  // ---------- напоминания ----------
  async function remind(chatId, msg, arg, me) {
    if (!arg) {
      const rows = (await db.select("requests", "mode=eq." + REMIND_MODE + "&select=id,lines")).filter((r) => r.lines && String(r.lines.tg) === String(chatId)).sort((a, b) => String(a.lines.at).localeCompare(String(b.lines.at)));
      const when = (iso) => dt(tzDate(new Date(iso))) + " " + tzTime(new Date(iso));
      if (!rows.length) return send(chatId, "⏰ Напоминаний нет.\nНапример: <code>/eslat 15:00 позвонить Гульноре</code>, <code>/eslat ertaga 10:00 …</code> (завтра), <code>/eslat 30 daqiqa …</code> (через 30 мин)");
      return send(chatId, "⏰ <b>Напоминания</b>\n\n" + rows.map((r) => "• " + when(r.lines.at) + " — " + esc(r.lines.text)).join("\n"), { reply_markup: { inline_keyboard: rows.slice(0, 10).map((r) => [{ text: cut("❌ " + tzTime(new Date(r.lines.at)) + " " + r.lines.text, 60), callback_data: "rd:" + r.id }]) } });
    }
    const r = parseRemind(arg, now());
    if (!r) return send(chatId, "Не понял время. Например: <code>/eslat 15:00 текст</code>, <code>/eslat ertaga 10:00 текст</code> (завтра), <code>/eslat 05.11 9:00 текст</code>, <code>/eslat 30 daqiqa текст</code> (через 30 мин)", { reply_to_message_id: msg.message_id });
    const row = (await db.insert("requests", { mode: REMIND_MODE, source: "config", lines: { tg: String(chatId), user_id: me.user.id, at: r.at.toISOString(), text: r.text.slice(0, 500) } }))[0];
    return send(chatId, "⏰ Напоминание поставлено: <b>" + dt(tzDate(r.at)) + " " + tzTime(r.at) + "</b>\n" + esc(r.text), { reply_to_message_id: msg.message_id, reply_markup: row && row.id ? { inline_keyboard: [[{ text: "❌ Отменить", callback_data: "rd:" + row.id }]] } : undefined });
  }
  // ---------- поиск везде ----------
  async function search(q, acc) {
    const need = []; const can = (n) => canAsk(acc, n);
    if (can("obyekt")) need.push("objects");
    const data = await loadData(need);
    const [prods, sups, wh] = await Promise.all([can("narx") ? db.all("products", "", "id,name,brand,size,unit,cost,price,supplier_id,status") : [], can("narx") || can("postavshik") || can("sklad") ? db.all("suppliers", "", "id,name") : [], can("sklad") ? db.all("warehouse", "", "id,name,qty,unit,supplier_id,product_id") : []]);
    const sn = new Map(sups.map((x) => [x.id, x.name]));
    const out = ["🔍 <b>«" + esc(q) + "»</b>"], kb = [];
    if (data.objects) {
      const ob = data.objects.filter((o) => hitAll(hay([o.name, o.client, o.phone, o.master, o.address]), q));
      if (ob.length) { out.push("", "🏠 <b>Объекты</b>: " + ob.length + (ob.length > 6 ? " (первые 6 — на кнопках)" : "")); ob.slice(0, 6).forEach((o) => kb.push([{ text: cut((o.name || "—") + (o.client ? " · " + o.client : ""), 60), callback_data: "o:" + o.id }])); }
    }
    if (prods.length) {
      const fin = acc.base === "boss" || !!(acc.perms && acc.perms.fin);
      const val = (p) => (fin ? Number(p.cost) || 0 : C.retailOf(p));
      const pl = prods.filter((p) => p.status !== "archive" && hitAll(hay([p.name, p.brand, p.size, sn.get(p.supplier_id)]), q));
      if (pl.length) { out.push("", "💲 <b>Товары</b>: " + pl.length); pl.slice(0, 5).forEach((p) => out.push("• " + esc(cut(p.name, 70)) + " — " + esc(sn.get(p.supplier_id) || "—") + " · " + (val(p) > 0 ? usd(val(p)) : "—"))); if (pl.length > 5) out.push("… полностью: <code>/narx " + esc(q) + "</code>"); }
    }
    if (can("postavshik")) {
      const sl = sups.filter((x) => hitAll(hay([x.name]), q));
      if (sl.length) { out.push("", "🚚 <b>Поставщики</b>"); sl.slice(0, 5).forEach((x) => out.push("• " + esc(x.name) + " — <code>/postavshik " + esc(x.name) + "</code>")); }
    }
    if (wh.length) {
      const wl = wh.filter((w) => Number(w.qty) > 0 && hitAll(hay([w.name]), q));
      if (wl.length) { out.push("", "📦 <b>На складе</b>"); wl.slice(0, 5).forEach((w) => out.push("• " + esc(cut(w.name, 70)) + " — " + C.fmt(Number(w.qty)) + " " + esc(w.unit || "шт"))); }
    }
    if (out.length === 1) out.push("", "Ничего не найдено.");
    return { text: out.join("\n"), reply_markup: kb.length ? { inline_keyboard: kb } : null };
  }
  // ---------- неделя / месяц ----------
  async function period(kind, acc) {
    const day = tzDate(now());
    const from = kind === "oy" ? day.slice(0, 8) + "01" : addDays(day, -((new Date(day + "T12:00:00Z").getUTCDay() + 6) % 7));
    const data = await loadData(["finance_ops"]);
    const ops = data.finance_ops.filter((x) => !x.voided && String(x.op_date || x.created_at || "").slice(0, 10) >= from && String(x.op_date || x.created_at || "").slice(0, 10) <= day);
    const salary = acc.base === "boss" || !!(acc.perms && acc.perms.salary);
    const sumT = (f) => C.round2(ops.filter(f).reduce((a, x) => a + (Number(x.amount) || 0), 0));
    const inCl = sumT((x) => x.type === "client_payment"), inCo = sumT((x) => x.type === "company_income");
    const outSup = sumT((x) => x.type === "supplier_payment"), outObj = sumT((x) => x.type === "expense"), outBon = sumT((x) => x.type === "bonus_payment");
    const exp = ops.filter((x) => x.type === "company_expense"), byCat = new Map();
    exp.forEach((x) => { const c = !salary && x.category === C.SALARY_CAT ? "Boshqa" : x.category || "Прочее"; byCat.set(c, (byCat.get(c) || 0) + (Number(x.amount) || 0)); });
    const outCo = C.round2(exp.reduce((a, x) => a + (Number(x.amount) || 0), 0));
    const tin = C.round2(inCl + inCo), tout = C.round2(outSup + outObj + outBon + outCo);
    const L = ["📈 <b>" + (kind === "oy" ? "Этот месяц" : "Эта неделя") + "</b> · " + dt(from) + " — " + dt(day), "",
      "➕ <b>Приход: " + usd(tin) + "</b>", "• от клиентов: " + usd(inCl), ...(inCo ? ["• приход компании: " + usd(inCo)] : []), "",
      "➖ <b>Расход: " + usd(tout) + "</b>", ...(outSup ? ["• поставщикам: " + usd(outSup)] : []), ...(outObj ? ["• расходы по объектам: " + usd(outObj)] : []), ...(outBon ? ["• бонусы мастерам: " + usd(outBon)] : []),
      ...(outCo ? ["• расходы компании: " + usd(outCo)] : []), ...[...byCat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, v]) => "   · " + esc(c) + ": " + usd(v)), "",
      "<b>Итого: " + (tin - tout >= 0 ? "+" : "−") + usd(Math.abs(tin - tout)) + "</b>"];
    return L.join("\n");
  }
  // ---------- курс ----------
  async function kurs(arg, me) {
    const cur = await lastRate();
    if (!arg) { const sr = await setRate(); return "💱 <b>Курс: " + (cur ? C.fmtDot(cur) + " сум" : "не найден") + "</b>" + (sr && sr.lines && sr.lines.by ? "\n(" + esc(sr.lines.by) + ", " + dt(tzDate(new Date(sr.lines.at))) + ")" : "") + "\nНовый курс: <code>/kurs 12 650</code>"; }
    if (!(me.acc.base === "boss" || (me.acc.perms && me.acc.perms.fin))) return "🔒 Курс меняет только руководитель или сотрудник с правом на финансы.";
    let r = toNum(String(arg).replace(/[^\d.,\s]/g, "").trim()); if (r > 0 && r < 100) r = Math.round(r * 1000);
    if (!(r >= 1000 && r < 100000)) return "Напишите курс в сумах: <code>/kurs 12 650</code>";
    const sr = await setRate(), lines = { rate: r, at: now().toISOString(), by: me.name };
    if (sr) await db.update("requests", "id=eq." + sr.id, { lines }); else await db.insert("requests", { mode: RATE_MODE, source: "config", lines });
    try { await db.insert("audit_log", { action: "Telegram: курс", entity: "rate", detail: C.fmtDot(r) + " сум · " + me.name, user_name: me.name, role: "telegram", ts: now().toISOString() }); } catch (e) {}
    return "✅ Курс: <b>" + C.fmtDot(r) + " сум</b> — теперь бот считает по нему.";
  }
  // ---------- ИИ ----------
  const untag = (t) => String(t || "").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const WEEK_UZ = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
  const fin$ = (acc) => !!acc && (acc.base === "boss" || !!(acc.perms && acc.perms.fin));
  const canNak = (acc) => (canAsk(acc, "obyekt") && money$(acc)) || canAsk(acc, "sklad");
  const r4 = (x) => Math.round((Number(x) || 0) * 1e4) / 1e4;
  const typing = (chatId, action = "typing") => tg("sendChatAction", { chat_id: chatId, action }).catch(() => {});
  // смета: сначала бесплатный Gemini (если подключён), не получилось — Claude (в пределах лимита)
  const canRead = async () => !!reader || (!!ai && (await aiState()).ok);
  async function readJson(args) {
    if (reader) { try { const r = await reader.json(args); if (r) return r; } catch (e) { console.error("tg gemini:", e && e.message); } }
    if (ai && (await aiState()).ok) return ai.json(args);
    return null;
  }

  // ---- лимит расходов ИИ в месяц (Аккаунты → Telegram-бот) ----
  async function aiState() {
    let rows = [];
    try { rows = await db.select("requests", "mode=in.(" + CFG_MODE + "," + AIU_MODE + ")&select=id,mode,lines"); } catch (e) { rows = []; }
    const c = rows.find((r) => r.mode === CFG_MODE), u = rows.find((r) => r.mode === AIU_MODE);
    const cf = aiCfg(c && c.lines), month = tzDate(now()).slice(0, 7);
    const spent = u && u.lines && u.lines.month === month ? Number(u.lines.usd) || 0 : 0;
    return { cfg: cf, spent, ok: spent < cf.limit };
  }
  const meterNew = () => { const m = { claude: 0, speech: 0, calls: 0, sec: 0, chars: 0 }; m.fn = (c) => { m.claude += c; m.calls++; }; return m; };
  async function spend(m, me) {
    const cl = m.claude, sp = m.speech, calls = m.calls, sec = m.sec, chars = m.chars, add = r4(cl + sp);
    if (!(add > 0)) return;
    m.claude = 0; m.speech = 0; m.calls = 0; m.sec = 0; m.chars = 0; // один счётчик не записывается дважды
    try {
      const month = tzDate(now()).slice(0, 7);
      const u = (await db.select("requests", "mode=eq." + AIU_MODE + "&select=id,lines&limit=1"))[0];
      const old = u && u.lines && typeof u.lines === "object" && !Array.isArray(u.lines) ? u.lines : {};
      const prev = old.month && old.month !== month ? Object.fromEntries(Object.entries({ ...(old.prev || {}), [old.month]: r4(old.usd) }).slice(-6)) : old.prev || {};
      const cur = old.month === month ? old : { month, usd: 0, claude: 0, speech: 0, calls: 0, sec: 0, chars: 0, users: {}, prev };
      const users = { ...(cur.users || {}) };
      if (me && me.user) users[me.user.id] = r4((users[me.user.id] || 0) + add);
      const lines = { ...cur, usd: r4((cur.usd || 0) + add), claude: r4((cur.claude || 0) + cl), speech: r4((cur.speech || 0) + sp), calls: (cur.calls || 0) + calls, sec: Math.round((cur.sec || 0) + sec), chars: (cur.chars || 0) + chars, users, at: now().toISOString() };
      if (u) await db.update("requests", "id=eq." + u.id, { lines }); else await db.insert("requests", { mode: AIU_MODE, source: "config", lines });
    } catch (e) { console.error("tg ai usage:", e && e.message); }
  }
  const LIMIT_MSG = (st) => "⚠️ Месячный лимит ИИ исчерпан (" + usd(st.cfg.limit) + ") — руководитель может увеличить его в программе: <b>Аккаунты → Telegram-бот</b>. Команды работают — /yordam";

  // ---- память диалога: последние 12 реплик за 6 часов; в базе хранится только зашифрованной ----
  const MEM_TTL = 6 * 3600e3, MEM_N = 12;
  let memK = null;
  const memKeyP = () => memK || (memK = memKey ? crypto.subtle.digest("SHA-256", new TextEncoder().encode("thermo-mem:" + memKey)).then((h) => crypto.subtle.importKey("raw", h, "AES-GCM", false, ["encrypt", "decrypt"])) : Promise.resolve(null));
  async function seal(obj) {
    const k = await memKeyP(); if (!k) return null;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(obj))));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return b64(out);
  }
  async function unseal(s) {
    try {
      const k = await memKeyP(); if (!k || !s) return null;
      const u = unb64(s);
      return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: u.subarray(0, 12) }, k, u.subarray(12))));
    } catch (e) { return null; }
  }
  async function memRow(chatId) { const rows = await db.select("requests", "mode=eq." + MEM_MODE + "&select=id,lines"); return rows.find((r) => r.lines && String(r.lines.tg) === String(chatId)) || null; }
  async function memLoad(chatId, me) {
    try {
      const row = await memRow(chatId);
      if (!row) return { row: null, turns: [], voice: false };
      const mine = row.lines.user_id === me.user.id;
      const d = mine && now().getTime() - Date.parse(row.lines.at || 0) < MEM_TTL ? await unseal(row.lines.enc) : null;
      return { row, turns: d && Array.isArray(d.t) ? d.t : [], voice: mine && !!row.lines.voice };
    } catch (e) { return { row: null, turns: [], voice: false }; }
  }
  async function memSave(chatId, me, mem, turn) {
    try {
      const enc = await seal({ t: [...mem.turns, turn].slice(-MEM_N) });
      if (!enc) return;
      const lines = { tg: String(chatId), user_id: me.user.id, at: now().toISOString(), enc, voice: !!mem.voice };
      if (mem.row) await db.update("requests", "id=eq." + mem.row.id, { lines }); else await db.insert("requests", { mode: MEM_MODE, source: "config", lines });
    } catch (e) { console.error("tg mem:", e && e.message); }
  }
  async function memClear(chatId) {
    const row = await memRow(chatId); if (!row) return;
    if (row.lines.voice) await db.update("requests", "id=eq." + row.id, { lines: { ...row.lines, enc: "" } }); else await db.del("requests", "id=eq." + row.id);
  }
  async function memVoice(chatId, me) {
    const row = await memRow(chatId);
    const mine = !!row && row.lines.user_id === me.user.id;
    const on = !(mine && row.lines.voice);
    const lines = { ...(row ? row.lines : {}), tg: String(chatId), user_id: me.user.id, voice: on, ...(mine ? {} : { enc: "", at: now().toISOString() }) };
    if (row) await db.update("requests", "id=eq." + row.id, { lines }); else await db.insert("requests", { mode: MEM_MODE, source: "config", lines });
    return on;
  }

  // «/taksiga ellik ming berdim» — сумма словами: ИИ достаёт сумму, валюту, приход/расход, статью
  async function aiMoney(text, m) {
    const j = await ai.json({ system: ["Extract one money operation from a short message of a company's expense chat in Uzbekistan (Uzbek Latin/Cyrillic or Russian).",
      "Reply with JSON only: {\"ok\":true,\"amount\":number,\"currency\":\"uzs\"|\"usd\",\"direction\":\"out\"|\"in\",\"category\":\"<exact name from a list>\",\"method\":\"cash\"|\"card\"|\"transfer\"} or {\"ok\":false} when there is no clear amount of money.",
      "Words: ming/минг/тысяча = 1000, mln/million/миллион = 1 000 000, yarim = 0.5, so'm/сум = UZS, $/dollar = USD; a number ≥ 1000 without currency is UZS. A 16-digit bank card number (e.g. 5614 6816 2508 3039), phone or account number is never the amount. direction in only for money received (prixod, kirim, tushdi, keldi, qarz qaytardi).",
      "Expense categories: " + expCats().join(" | "), "Income categories: " + incCats().join(" | ")].join("\n"), text: slashText(text), meter: m && m.fn });
    if (!j || !j.ok || !amountSane(j.amount, j.currency === "usd" ? "usd" : "uzs")) return null;
    const dir = j.direction === "in" ? "i" : "e", list = dir === "i" ? incCats() : expCats();
    let c = list.indexOf(String(j.category || "")); if (c < 0) c = guessCat(text, dir);
    return { v: Math.round(Number(j.amount) * 100) / 100, cur: j.currency === "usd" ? "usd" : "uzs", dir, method: j.method === "card" || j.method === "transfer" ? j.method : "cash", cat: c, rate: findRate(text), ai: true };
  }
  function aiTools(acc) {
    const T = [];
    const add = (need, name, description, props = {}, required = []) => { if (!need || canAsk(acc, need)) T.push({ name, description, input_schema: { type: "object", properties: props, required } }); };
    const dayP = { day: { type: "string", description: "YYYY-MM-DD (bo'sh — bugun)" } };
    const S = { type: "string" };
    add("kassa", "kassa", "Kassa hisoboti (naqd so'm, $, karta): ostatka, kirim, chiqim, yakun — bir kun uchun.", dayP);
    add("bugun", "day_flow", "Bir kundagi barcha kirim-chiqim operatsiyalari ro'yxati.", dayP);
    add("hafta", "period", "Shu hafta yoki shu oy: kirim, chiqim, rasxodlar turlari bo'yicha, sof natija.", { kind: { type: "string", enum: ["week", "month"] } }, ["kind"]);
    add("hafta", "compare_months", "Oxirgi oylarni solishtirish: kirim (mijozlar, kompaniya), chiqim turlari, kompaniya rasxodlari kategoriyalar bo'yicha, sof oqim" + (fin$(acc) ? ", shu oyda ochilgan obyektlar foydasi" : "") + ". «Nega bu oy foyda/kirim kam?» kabi savollar uchun.", { months: { type: "integer", description: "2–12, odatda 3" } });
    add("hafta", "top_expenses", "Davr ichidagi eng katta chiqimlar (kompaniya rasxodlari, postavshiklarga, obyekt rasxodlari, bonuslar) va kompaniya rasxodlari kategoriyalar bo'yicha.", { from: { type: "string", description: "YYYY-MM-DD (bo'sh — oy boshi)" }, to: { type: "string", description: "YYYY-MM-DD (bo'sh — bugun)" }, limit: { type: "integer" } });
    add("tekshir", "unentered_expenses", "Ishchi guruhda yozilgan, lekin dasturga kiritilmagan rasxod/prixodlarni topadi va foydalanuvchiga belgilab kiritish kartochkasini yuboradi (✅ bilan kiritiladi). from — qaysi sanadan (YYYY-MM-DD).", { from: { type: "string" } });
    add("kurs", "rate", "Joriy dollar kursi (so'm).");
    add("qarz", "client_debts", "Mijozlar qarzi (obyektlar bo'yicha). query — obyekt/mijoz nomi bo'yicha filtr.", { query: S });
    add("postavshik", "supplier_debts", "Postavshiklarga qarzlar. query — postavshik nomi.", { query: S });
    add("obyekt", "find_objects", "Obyektlarni qidirish (nomi, mijoz, telefon, usta, manzil). Natija: id, nomi, mijoz, holati, qarz.", { query: S }, ["query"]);
    add("obyekt", "object_details", "Bitta obyekt: summary — holati va summalar; payments — to'lovlar; materials — postavkalar va tovarlar.", { id: S, part: { type: "string", enum: ["summary", "payments", "materials"] } }, ["id"]);
    if (fin$(acc)) add("obyekt", "object_profit", "Obyektlar foydasi: sotuv, tannarx, foyda, marja %, qarz. sort: margin — eng past marja; profit — eng kam foyda; debt — eng katta qarz.", { sort: { type: "string", enum: ["margin", "profit", "debt"] }, limit: { type: "integer" }, all: { type: "boolean", description: "yopilgan obyektlar ham" } });
    if (money$(acc)) add("obyekt", "client_facts", "Mijozga xabar yozish uchun faktlar: obyekt, mijoz, jami, to'langan, qarz ($ va so'mda), oxirgi to'lov sanasi.", { id: S }, ["id"]);
    if (money$(acc)) add("obyekt", "propose_client_payment", "Mijoz to'lovini kiritish: foydalanuvchiga tasdiqlash kartochkasi yuboriladi, ✅ bosilgandan keyin dasturga yoziladi.", { object_id: S, amount: { type: "number" }, currency: { type: "string", enum: ["usd", "uzs"] }, method: { type: "string", enum: ["cash", "card", "transfer"] }, rate: { type: "number", description: "so'm kursi (agar aytilgan bo'lsa)" } }, ["object_id", "amount", "currency"]);
    add("narx", "product_prices", "Tovar narxlari postavshiklar bo'yicha (arzonidan), skladdagi soni bilan.", { query: S }, ["query"]);
    add("narx", "compare_prices", "Narxlarni solishtirish (40 tagacha tovar): nomi, brend, o'lcham, postavshik, narx, skladda. analogs=true — shu tovarning boshqa postavshiklardagi o'xshashlari.", { query: S, analogs: { type: "boolean" } }, ["query"]);
    add("sklad", "warehouse_stock", "Sklad Thermo'da bor tovarlar va qoldiq.", { query: S }, ["query"]);
    add("dostavka", "deliveries", "Yetkazilmagan tovarlari bor obyektlar va ular.");
    if (ZKON) add("obyekt", "propose_supplier_order", "Obyekt postavkasini postavshiklarga zakaz qilish: har bir postavshikka o'z tovarlari o'z Telegram guruhiga ketadi, dostavka listi dostavshikka boradi. Foydalanuvchiga kartochka yuboriladi, ✅ bosilgandan keyin yuboriladi. batch_no — postavka raqami (bo'sh — oxirgisi).", { object_id: { type: "string" }, batch_no: { type: "integer" } }, ["object_id"]);
    add("dostavka", "propose_delivered", "Obyekt tovarlarini «yetkazildi» deb belgilash: tasdiqlash kartochkasi yuboriladi. batch_no — postavka raqami (bo'sh — hammasi).", { object_id: S, batch_no: { type: "integer" } }, ["object_id"]);
    if (SM) add("smeta", "make_estimate", "Tovarlar ro'yxatidan smeta: bazadagi tovarlarga moslab narx va jami summa; dasturga import qilinadigan Excel ham yuboriladi. suppliers — qaysi postavshik(lar)dan, foydalanuvchi aytgan tartibda (ixtiyoriy).", { items: { type: "array", items: { type: "object", properties: { name: S, qty: { type: "number" }, unit: S, code: S }, required: ["name"] } }, suppliers: S }, ["items"]);
    add(null, "group_messages", "Botlar guruhlariga yozilgan/tashlangan HAMMA narsa (xabarlar, rasm, fayl, nakladnoy, ovozli) — bot ularni eslab qoladi. Kim, qachon, qaysi guruhda nima yozgani/tashlagani so'ralsa shuni ishlating. query — so'zlar (hammasi bo'lishi kerak; nom, tovar, summa, № …); group — guruh nomidan bo'lak; from — kim yozgani; from/to sanalar — YYYY-MM-DD; kind — photo|document|voice|text. Hech narsa topilmasa so'zni boshqa yozuvda (lotin/kirill, qisqaroq) yana qidiring.", { query: S, group: S, from_name: S, from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" }, kind: S, limit: { type: "integer", description: "1–60, odatda 30" } });
    add(null, "save_note", "Foydalanuvchining eslab qolinadigan gapini dasturdagi «Заметки»ga saqlash (savol bo'lmasa).", { title: S, text: S }, ["text"]);
    add(null, "set_reminder", "Belgilangan vaqtda Telegram'da eslatma yuborish.", { at: { type: "string", description: "ISO vaqt, Toshkent: 2026-11-02T15:00:00+05:00" }, text: S }, ["at", "text"]);
    return T;
  }
  const TOOL_NEED = { kassa: "kassa", day_flow: "bugun", period: "hafta", compare_months: "hafta", top_expenses: "hafta", rate: "kurs", client_debts: "qarz", supplier_debts: "postavshik", find_objects: "obyekt", object_details: "obyekt", object_profit: "obyekt", client_facts: "obyekt", propose_client_payment: "obyekt", product_prices: "narx", compare_prices: "narx", warehouse_stock: "sklad", deliveries: "dostavka", propose_delivered: "dostavka", propose_supplier_order: "obyekt", make_estimate: "smeta", unentered_expenses: "tekshir" };
  async function aiRun(name, a, me, msg, m) {
    const acc = me.acc, d0 = tzDate(now());
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(a.day || "")) ? a.day : d0;
    const NO = "Bu ma'lumot foydalanuvchiga ochilmagan.";
    if (TOOL_NEED[name] && !canAsk(acc, TOOL_NEED[name])) return NO;
    if (name === "object_profit" && !fin$(acc)) return NO;
    if ((name === "client_facts" || name === "propose_client_payment") && !money$(acc)) return NO;
    if (name === "kassa") return untag(await kassa(day));
    if (name === "day_flow") return untag(await today(day));
    if (name === "period") return untag(await period(a.kind === "month" ? "oy" : "hafta", acc));
    if (name === "compare_months") return compareMonths(Math.min(12, Math.max(2, Number(a.months) || 3)), acc);
    if (name === "top_expenses") return topExpenses(a.from, a.to, Math.min(40, Math.max(5, Number(a.limit) || 15)), acc);
    if (name === "rate") { const r = await lastRate(); return r ? "Kurs: " + r + " so'm" : "Kurs topilmadi"; }
    if (name === "group_messages") return grpSearch(a, me);
    if (name === "client_debts") { const r = await debts(a.query || ""); return untag(typeof r === "string" ? r : r.text); }
    if (name === "supplier_debts") return untag(await supDebts(a.query || ""));
    if (name === "find_objects") {
      const data = await loadData(["objects", "finance_ops"]);
      const list = data.objects.filter((o) => hitAll(hay([o.name, o.client, o.phone, o.master, o.address]), a.query || ""));
      if (!list.length) return "Topilmadi.";
      return list.slice(0, 15).map((o) => { const f = C.calcObject(o, data.finance_ops); return [o.id, o.name, o.client || "", o.phone || "", C.stById(o.status).label, money$(acc) ? "qarz " + C.round2(f.clientDebt) + " $" : ""].join(" | "); }).join("\n") + (list.length > 15 ? "\n… yana " + (list.length - 15) : "");
    }
    if (name === "object_details") {
      const data = await loadData(["objects", "finance_ops", "masters"]);
      const o = data.objects.find((x) => x.id === a.id);
      if (!o) return "Obyekt topilmadi.";
      const v = a.part === "payments" ? (money$(acc) ? objPays(o, data) : objCard(o, data, acc)) : a.part === "materials" ? objMats(o, acc) : objCard(o, data, acc);
      return untag(v.text);
    }
    if (name === "object_profit") return objProfit(a.sort, Math.min(40, Math.max(5, Number(a.limit) || 15)), !!a.all);
    if (name === "client_facts") return clientFacts(a.id);
    if (name === "propose_client_payment") return proposePay(msg.chat.id, me, a);
    if (name === "product_prices") return untag(await prices(a.query || "", acc));
    if (name === "compare_prices") return comparePrices(a.query || "", !!a.analogs, acc);
    if (name === "warehouse_stock") return untag(await stock(a.query || ""));
    if (name === "deliveries") {
      const data = await loadData(["objects", "masters", "suppliers"]);
      const list = data.objects.filter((o) => C.isLive(o) && o.status !== "closed" && pendingItems(o).length);
      return list.length ? list.slice(0, 10).map((o) => "id " + o.id + "\n" + untag(delivCard(o, data).text)).join("\n\n") : "Hammasi yetkazilgan.";
    }
    if (name === "propose_delivered") return proposeDeliv(msg.chat.id, me, a);
    if (name === "propose_supplier_order") {
      if (!ZKON || !canOrder(me, await zkCfg())) return "Zakaz yuborish bu foydalanuvchiga ruxsat etilmagan.";
      const o = /^[0-9a-f-]{36}$/i.test(String(a.object_id || "")) ? (await db.select("objects", "id=eq." + a.object_id + "&select=*"))[0] : null;
      if (!o) return "Obyekt topilmadi — avval find_objects bilan id ni top.";
      const bs = C.objBatches(o); const no = Number(a.batch_no) || (bs.length ? Math.max(...bs.map((b) => b.no)) : 0);
      if (!no) return "Bu obyektda postavka yo'q.";
      const v = await ordView(o.id, no, me);
      await send(msg.chat.id, v.text, v.reply_markup ? { reply_markup: v.reply_markup } : {});
      return "Zakaz kartochkasi yuborildi (" + (o.name || "") + ", " + no + "-postavka). Foydalanuvchi ✅ bosishi kerak.";
    }
    if (name === "unentered_expenses") {
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(a.from || "")) ? a.from : addDays(d0, -30);
      const r = await reconcile(msg.chat.id, me, from, null);
      return r && r.n ? "Kartochka yuborildi: " + r.n + " ta kiritilmagan topildi; foydalanuvchi belgilab ✅ bosadi." : "Natija foydalanuvchiga yuborildi (kiritilmagani yo'q yoki eski xabarlar uchun eksport fayli kerak).";
    }
    if (name === "make_estimate") return (await estimate(a.items, a.suppliers || "", me, msg.chat.id, m)).summary;
    if (name === "save_note") { await saveNote({ ...msg, text: [a.title, a.text].filter(Boolean).join("\n") }, me); return "Saqlandi (foydalanuvchiga tasdiq va tugmalar yuborildi)."; }
    if (name === "set_reminder") {
      const at = new Date(String(a.at || ""));
      if (isNaN(at) || at.getTime() <= now().getTime()) return "Vaqt noto'g'ri yoki o'tib ketgan.";
      const row = (await db.insert("requests", { mode: REMIND_MODE, source: "config", lines: { tg: String(msg.chat.id), user_id: me.user.id, at: at.toISOString(), text: String(a.text || "").slice(0, 500) } }))[0];
      await send(msg.chat.id, "⏰ Напоминание поставлено: <b>" + dt(tzDate(at)) + " " + tzTime(at) + "</b>\n" + esc(a.text || ""), { reply_markup: row && row.id ? { inline_keyboard: [[{ text: "❌ Отменить", callback_data: "rd:" + row.id }]] } : undefined });
      return "Qo'yildi (foydalanuvchiga tasdiq yuborildi).";
    }
    return "Noma'lum funksiya.";
  }
  // ---- данные для анализа ----
  const opDay = (x) => String(x.op_date || x.created_at || "").slice(0, 10);
  async function compareMonths(n, acc) {
    const fin = fin$(acc), salary = acc.base === "boss" || !!(acc.perms && acc.perms.salary);
    const data = await loadData(fin ? ["finance_ops", "objects"] : ["finance_ops"]);
    const day = tzDate(now()), months = [];
    let y = Number(day.slice(0, 4)), mo = Number(day.slice(5, 7));
    for (let i = 0; i < n; i++) { months.unshift(y + "-" + String(mo).padStart(2, "0")); if (--mo === 0) { mo = 12; y--; } }
    return months.map((mm) => {
      const ops = data.finance_ops.filter((x) => !x.voided && opDay(x).slice(0, 7) === mm);
      const s = (f) => C.round2(ops.filter(f).reduce((a, x) => a + (Number(x.amount) || 0), 0));
      const cats = new Map();
      ops.filter((x) => x.type === "company_expense").forEach((x) => { const c = !salary && x.category === C.SALARY_CAT ? "Boshqa" : x.category || "Прочее"; cats.set(c, (cats.get(c) || 0) + (Number(x.amount) || 0)); });
      const inCl = s((x) => x.type === "client_payment"), inCo = s((x) => x.type === "company_income"), sup = s((x) => x.type === "supplier_payment"), obj = s((x) => x.type === "expense"), bon = s((x) => x.type === "bonus_payment"), co = s((x) => x.type === "company_expense");
      let t = mm + (mm === day.slice(0, 7) ? " (joriy oy, " + Number(day.slice(8)) + "-kungacha)" : "") + ": kirim — mijozlardan " + inCl + " $, kompaniya prixodi " + inCo + " $; chiqim — postavshiklarga " + sup + " $, obyekt rasxodlari " + obj + " $, ustalarga bonus " + bon + " $, kompaniya rasxodlari " + co + " $" + (cats.size ? " (" + [...cats].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, v]) => c + " " + C.round2(v)).join(", ") + ")" : "") + "; sof pul oqimi " + C.round2(inCl + inCo - sup - obj - bon - co) + " $";
      if (fin) {
        const ob = data.objects.filter((o) => C.isLive(o) && String(o.created_at || "").slice(0, 7) === mm).map((o) => C.calcObject(o, data.finance_ops));
        const sale = ob.reduce((a, f) => a + f.saleNet, 0), gross = ob.reduce((a, f) => a + f.gross, 0);
        t += "; shu oyda ochilgan obyektlar: " + ob.length + " ta, sotuv " + C.round2(sale) + " $, foyda " + C.round2(gross) + " $" + (sale > 0 ? " (marja " + C.round2((gross / sale) * 100) + "%)" : "");
      }
      return t;
    }).join("\n");
  }
  async function topExpenses(from, to, limit, acc) {
    const day = tzDate(now());
    const f = /^\d{4}-\d{2}-\d{2}$/.test(from || "") ? from : day.slice(0, 8) + "01", t = /^\d{4}-\d{2}-\d{2}$/.test(to || "") ? to : day;
    const salary = acc.base === "boss" || !!(acc.perms && acc.perms.salary);
    const data = await loadData(["finance_ops", "objects", "suppliers"]);
    const on = new Map(data.objects.map((o) => [o.id, o.name])), sn = new Map(data.suppliers.map((s) => [s.id, s.name]));
    const ops = data.finance_ops.filter((x) => !x.voided && ["company_expense", "supplier_payment", "expense", "bonus_payment"].includes(x.type) && opDay(x) >= f && opDay(x) <= t && (salary || x.category !== C.SALARY_CAT));
    const cats = new Map();
    ops.filter((x) => x.type === "company_expense").forEach((x) => cats.set(x.category || "Прочее", (cats.get(x.category || "Прочее") || 0) + (Number(x.amount) || 0)));
    const tot = ops.reduce((a, x) => a + (Number(x.amount) || 0), 0);
    return [f + " — " + t + ": jami chiqim " + C.round2(tot) + " $",
      "Kompaniya rasxodlari kategoriyalar bo'yicha: " + ([...cats].sort((a, b) => b[1] - a[1]).map(([c, v]) => c + " " + C.round2(v) + " $").join(", ") || "yo'q"),
      "Eng kattalari:", ...ops.sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0)).slice(0, limit).map((x) => dt(opDay(x)) + " · " + C.opName(x) + " · " + C.round2(x.amount) + " $" + [x.category, on.get(x.object_id), sn.get(x.supplier_id)].filter(Boolean).map((v) => " · " + v).join("") + (x.note ? " · " + cut(x.note, 60) : ""))].join("\n");
  }
  async function objProfit(sort, limit, all) {
    const data = await loadData(["objects", "finance_ops"]);
    const rows = data.objects.filter((o) => C.isLive(o) && (all || o.status !== "closed")).map((o) => ({ o, f: C.calcObject(o, data.finance_ops) })).filter((r) => r.f.saleNet > 0.004);
    rows.sort(sort === "profit" ? (a, b) => a.f.gross - b.f.gross : sort === "debt" ? (a, b) => b.f.clientDebt - a.f.clientDebt : (a, b) => a.f.margin - b.f.margin);
    const S = rows.reduce((a, r) => a + r.f.saleNet, 0), G = rows.reduce((a, r) => a + r.f.gross, 0);
    return ["Obyektlar: " + rows.length + " ta, sotuv " + C.round2(S) + " $, foyda " + C.round2(G) + " $" + (S > 0 ? ", o'rtacha marja " + C.round2((G / S) * 100) + "%" : ""),
      ...rows.slice(0, limit).map((r) => r.o.name + (r.o.client ? " (" + r.o.client + ")" : "") + " · " + C.stById(r.o.status).label + " · sotuv " + C.round2(r.f.saleNet) + " $ · tannarx " + C.round2(r.f.costNet) + " $ · foyda " + C.round2(r.f.gross) + " $ · marja " + C.round2(r.f.margin) + "% · qarz " + C.round2(r.f.clientDebt) + " $ · id " + r.o.id)].join("\n");
  }
  async function comparePrices(q, analogs, acc) {
    const [prods, sups, wh] = await Promise.all([db.all("products", "", "id,code,sku,name,brand,size,unit,cost,price,supplier_id,status"), db.all("suppliers", "", "id,name"), db.all("warehouse", "", "id,product_id,qty")]);
    const act = prods.filter((p) => p.status !== "archive");
    const sn = new Map(sups.map((s) => [s.id, s.name]));
    const wq = new Map(); wh.forEach((w) => { if (w.product_id && Number(w.qty) > 0) wq.set(w.product_id, (wq.get(w.product_id) || 0) + Number(w.qty)); });
    const fin = fin$(acc);
    let list;
    if (analogs) { const base = act.filter((p) => hitAll(hay([p.name, p.brand, p.size]), q))[0]; list = C.buildMatcher(act)(base ? base.name + " " + (base.size || "") : q).map((r) => r.p); if (base && !list.includes(base)) list.unshift(base); }
    else list = act.filter((p) => hitAll(hay([p.name, p.brand, p.size, sn.get(p.supplier_id)]), q));
    if (!list.length) return "Topilmadi.";
    list.sort((a, b) => (C.retailOf(a) || 1e9) - (C.retailOf(b) || 1e9));
    return list.slice(0, 40).map((p) => [p.name, p.brand || "", p.size || "", sn.get(p.supplier_id) || "—", (fin ? "zakup " + C.round2(Number(p.cost) || 0) + " $, " : "") + "sotuv " + C.round2(C.retailOf(p)) + " $", wq.get(p.id) ? "skladda " + C.fmt(wq.get(p.id)) : ""].join(" | ")).join("\n") + (list.length > 40 ? "\n… yana " + (list.length - 40) : "");
  }
  async function clientFacts(id) {
    const data = await loadData(["objects", "finance_ops"]);
    const o = data.objects.find((x) => x.id === id);
    if (!o) return "Obyekt topilmadi.";
    const f = C.calcObject(o, data.finance_ops), rate = await lastRate();
    const last = data.finance_ops.filter((x) => x.object_id === o.id && x.type === "client_payment" && !x.voided).map(opDay).sort().pop();
    return ["Obyekt: " + (o.name || ""), "Mijoz: " + (o.client || "—"), o.address ? "Manzil: " + o.address : "", "Jami summa: " + C.round2(f.saleNet) + " $", "To'langan: " + C.round2(f.paidClient) + " $",
      "Qarz: " + C.round2(f.clientDebt) + " $" + (rate >= 1000 && f.clientDebt > 0 ? " ≈ " + C.fmtDot(Math.round((f.clientDebt * rate) / 1000) * 1000) + " so'm (kurs " + C.fmtDot(rate) + ")" : ""),
      "Oxirgi to'lov: " + (last ? dt(last) : "yo'q"), "Kompaniya: Thermo Engineering"].filter(Boolean).join("\n");
  }
  const AI_SYS = [
    "Ты — Telegram-помощник компании Thermo Engineering (Ташкент: монтаж отопления, водоснабжения, канализации). Работаешь с данными из программы компании.",
    "Правила:",
    "- Цифры и факты бери только из функций, ничего не выдумывай. Если нужной функции нет — скажи, что эти данные его аккаунту не открыты.",
    "- В программе суммы в $; наличные бывают и в сумах.",
    "- Если спрашивают о конкретном объекте или клиенте: сначала find_objects, потом нужная функция. Записи в [ ] в прошлых ответах — твои внутренние заметки (id и запросы); пользуйся ими, пользователю не показывай.",
    "- Если спрашивают, кто что написал в группах, какой файл/фото/накладную прислал, что и когда пришло (например «Что Water Pro прислал 23 ноября?», «Что Рамз ака писал в группу?», «Когда пришла труба PPR?») — group_messages: бот запоминает всё в группах. В ответе укажи дату, группу, кто написал; если есть ссылка — добавь. Не говори «не помню» — сначала поищи.",
    "- Если спрашивают о невнесённых расходах из группы (например «внеси всё невнесённое с 23-го») — unentered_expenses: бот сам помнит сообщения группы и пришлёт карточку. Не говори «не могу».",
    "- Если просят внести деньги или отметить «доставлено» — propose_client_payment / propose_delivered: они присылают карточку подтверждения, ничего не записывается, пока пользователь не нажмёт ✅. Не говори «внесено». Расходы/приходы компании пишутся только в рабочей группе через «/» (например /taksi 50 000).",
    "- Если просят написать сообщение клиенту: возьми факты из client_facts и напиши вежливое сообщение, готовое к отправке (на языке, который просят, 3–6 предложений, в конце «С уважением, Thermo Engineering»). Внутренние данные (себестоимость, прибыль, маржа, поставщик) в сообщение клиенту не пиши.",
    "- Если просят смету по списку товаров — это отдельный бот: " + SMETA_BOT + " (скажи отправить список туда). Если спрашивают цену одного товара — product_prices.",
    "- В аналитических вопросах (почему мало прибыли, куда ушли деньги, какой объект убыточный) — возьми цифры из compare_months, top_expenses, object_profit и дай короткий вывод: 2–3 главные причины с цифрами.",
    "- При сравнении цен compare_prices: назови самый дешёвый и разницу; если просят аналоги — analogs=true.",
    "- Если сообщение не вопрос, а то, что нужно запомнить (задача, идея, информация) — save_note. Если просят напомнить в определённое время — set_reminder (время ташкентское, +05:00).",
    "- Ответ: на русском языке, коротко, простым текстом — без Markdown, таблиц и **. Числа: 1 250,50 $.",
    "- После save_note, set_reminder, propose_*, make_estimate карточка уже отправлена пользователю — не пиши лишнего или напиши одно короткое предложение.",
  ].join("\n");
  const CARD_TOOLS = ["save_note", "set_reminder", "propose_client_payment", "propose_delivered", "make_estimate", "unentered_expenses"];
  async function aiAnswer(msg, me, opts = {}) {
    const chatId = msg.chat.id;
    const own = !opts.meter, m = opts.meter || meterNew();
    const st = await aiState();
    if (!st.ok) { if (own) await spend(m, me); await saveNote(msg, me); return send(chatId, LIMIT_MSG(st)); }
    typing(chatId);
    const mem = await memLoad(chatId, me);
    const nowD = now(), day = tzDate(nowD);
    const dyn = ["Пользователь: " + me.name + " (" + (me.acc.label || me.acc.id || "") + "). Сегодня " + dt(day) + ", " + WEEK_UZ[dowOf(day)] + ", время " + tzTime(nowD) + " (Ташкент).",
      opts.spoken ? "Это сообщение переведено из голоса в текст (в словах могут быть ошибки — понимай по смыслу). Твой ответ будет прочитан голосом: 1–4 коротких предложения, без списков и символов." : ""].filter(Boolean).join("\n");
    const hist = [];
    mem.turns.forEach((t) => { hist.push({ role: "user", content: String(t.u || "…") }); hist.push({ role: "assistant", content: String(t.a || "…") + (t.x ? "\n[" + t.x + "]" : "") }); });
    const parts = [];
    const rq = msg.reply_to_message;
    if (rq && rq.text) parts.push("(Пользователь отвечает на сообщение: «" + cut(untag(rq.text), 1500) + "»)");
    parts.push(String(msg.text || ""));
    let r;
    try { r = await ai.chat({ system: [AI_SYS, dyn], messages: [...hist, { role: "user", content: parts.join("\n\n") }], tools: aiTools(me.acc), runTool: (n, a) => aiRun(n, a, me, msg, m), meter: m.fn }); }
    catch (e) {
      console.error("tg ai:", e && e.message);
      if (own) await spend(m, me);
      return send(chatId, "⚠️ ИИ не ответил" + (e && /^AI (401|403)/.test(e.message || "") ? " (ключ не работает)" : e && /^AI 429/.test(e.message || "") ? " (слишком много запросов — чуть позже)" : "") + ". Команды работают — /yordam", { reply_markup: qkb(me.acc) });
    }
    const t = String(r.text || "").replace(/\*\*/g, "").trim();
    const quiet = r.used.some((u) => CARD_TOOLS.includes(u.name)) && t.length < 160;
    if (t && !quiet) await tg("sendMessage", { chat_id: chatId, text: cut(t, 4000), reply_to_message_id: msg.message_id, disable_web_page_preview: true });
    else if (!t && !r.used.length) await send(chatId, "Не понял. /yordam");
    // голосом: на голосовое — всегда; на текст — если человек включил /ovoz
    if (t && !quiet && voice && voice.tts && upload && st.cfg.speak !== "never" && (opts.spoken || mem.voice)) {
      try {
        typing(chatId, "record_voice");
        const v = await voice.speak(t, st.cfg.voice);
        if (v) { m.speech += v.cost; m.chars += v.chars; await upload("sendVoice", { chat_id: chatId, reply_to_message_id: msg.message_id }, { name: v.name || "javob.ogg", bytes: v.bytes, mime: v.mime || "audio/ogg", field: "voice" }); }
      } catch (e) { console.error("tg tts:", e && e.message); }
    }
    const x = r.used.filter((u) => u.input && (u.input.id || u.input.object_id || u.input.query)).map((u) => u.name + " " + JSON.stringify(u.input)).join("; ").slice(0, 600);
    await memSave(chatId, me, mem, { u: cut(String(msg.text || ""), 1200), a: cut(t || (r.used.length ? "(отправлена карточка: " + r.used.map((u) => u.name).join(", ") + ")" : "…"), 1500), x, at: now().toISOString() });
    if (own) await spend(m, me);
  }
  // ---- текст в личном чате: ответ на вопрос бота, иначе ИИ / заметка ----
  async function handleText(msg, me, opts = {}) {
    const rq = msg.reply_to_message, fromBot = rq && rq.from && rq.from.is_bot, rt = fromBot ? String(rq.text || "") : "";
    if (rt.startsWith("💳 Добавить оплату") || rt.startsWith("💳 To'lov qo'shish")) return payReply(msg, rq, me);
    if (rt.startsWith(OBJ_PICK_MARK)) return actObjSearch(msg, rq, me);
    if (rt.startsWith(NEWOBJ_MARK)) return actNewObj(msg, rq, me);
    if (rt.startsWith(SMETA_MARK)) return SM ? smetaFromText(msg, me, msg.text, opts.meter) : send(msg.chat.id, "📋 Сметы — в отдельном боте: " + SMETA_BOT);
    if (rt.startsWith(NAK_MARK)) return send(msg.chat.id, "🧾 Пришлите фото накладной или PDF (ответом на это сообщение).");
    const pr = fromBot ? PROMPTS.find((x) => rt.startsWith(x.mark)) : null;
    if (pr) return runCommand(msg.chat.id, msg, { name: pr.name, arg: msg.text }, me);
    if (ai) return aiAnswer(msg, me, opts);
    return saveNote(msg, me);
  }
  // ---- голосовые: речь → текст → как обычное сообщение; ответ — и голосом ----
  async function onVoice(msg, me) {
    const chatId = msg.chat.id, v = msg.voice || msg.audio || msg.video_note;
    if (!voice || !file) return send(chatId, "🎙 Распознавание голоса ещё не подключено — напишите текстом.");
    if ((Number(v.duration) || 0) > 300) return send(chatId, "🎙 Пришлите голосовое до 5 минут.");
    if ((Number(v.file_size) || 0) > 20e6) return send(chatId, "🎙 Файл слишком большой.");
    const st = await aiState();
    if (!st.ok) return send(chatId, LIMIT_MSG(st));
    typing(chatId);
    const m = meterNew();
    let r;
    try {
      const f = await file(v.file_id);
      r = await voice.transcribe(f.bytes, { name: msg.video_note ? "video.mp4" : msg.audio ? v.file_name || "audio.mp3" : "voice.ogg", mime: v.mime_type || (msg.video_note ? "video/mp4" : "audio/ogg"), sec: Number(v.duration) || 0 });
    } catch (e) {
      console.error("tg stt:", e && e.message);
      return send(chatId, "⚠️ Не удалось распознать голосовое" + (/STT (401|403)/.test((e && e.message) || "") ? " (ключ распознавания не работает)" : "") + " — напишите текстом.");
    }
    m.speech += r.cost || 0; m.sec += r.sec || 0;
    if (!r.text) { await spend(m, me); return send(chatId, "🎙 Не разобрал — скажите чётче или напишите."); }
    await send(chatId, "🎙 <i>" + esc(cut(r.text, 1500)) + "</i>", { reply_to_message_id: msg.message_id });
    try { return await handleText({ ...msg, text: r.text }, me, { spoken: true, meter: m }); }
    finally { await spend(m, me); }
  }

  // ---------- смета и накладная (фото / PDF / текст) ----------
  function mediaKind(msg) {
    const cap = String(msg.caption || "").trim();
    const pc = cap.startsWith("/") ? parseCommand(cap) : null;
    if (pc && pc.name === "smeta") return "smeta";
    if (pc && pc.name === "nakladnoy") return "nak";
    const rq = msg.reply_to_message, t = rq && rq.from && rq.from.is_bot ? String(rq.text || "") : "";
    return t.startsWith(SMETA_MARK) ? "smeta" : t.startsWith(NAK_MARK) ? "nak" : "auto";
  }
  const IMG = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  function mediaSource(msg) {
    if (msg.photo && msg.photo.length) { const p = msg.photo[msg.photo.length - 1]; return { id: p.file_id, size: p.file_size || 0, mime: "image/jpeg" }; }
    const d = msg.document; if (!d) return null;
    const mt = String(d.mime_type || "").toLowerCase(), nm = String(d.file_name || "").toLowerCase();
    if (mt === "application/pdf" || nm.endsWith(".pdf")) return { id: d.file_id, size: d.file_size || 0, pdf: true };
    if (IMG.includes(mt)) return { id: d.file_id, size: d.file_size || 0, mime: mt };
    if (/\.(jpe?g)$/.test(nm)) return { id: d.file_id, size: d.file_size || 0, mime: "image/jpeg" };
    if (/\.png$/.test(nm)) return { id: d.file_id, size: d.file_size || 0, mime: "image/png" };
    return null;
  }
  const SMETA_SYS = "From the user's message or document (Uzbek/Russian), extract the list of goods for a price estimate (plumbing, heating, construction materials). Reply with JSON only: {\"suppliers\":\"supplier names the user asked to use, in the same order, or empty\",\"items\":[{\"name\":\"item name as written, with size/diameter\",\"qty\":number,\"unit\":\"шт|м|кг|компл|...\",\"code\":\"article/code if written, else empty\"}]}. qty default 1. Keep the original order, do not invent or merge items.";
  const NAK_SYS = "Extract a supplier invoice (накладная / hisob-faktura / счёт) from the image or PDF. Reply with JSON only: {\"supplier\":\"seller company name\",\"number\":\"invoice number or empty\",\"date\":\"YYYY-MM-DD or empty\",\"currency\":\"uzs\"|\"usd\",\"items\":[{\"name\":\"goods name with size\",\"qty\":number,\"unit\":\"шт|м|кг|...\",\"price\":number}],\"total\":number}. price — price per unit (without VAT if both are given). Numbers like «1 250 000,00» → 1250000. Use exactly what is written; do not invent lines.";
  async function onDoc(msg, me, kind) {
    if (kind === "auto" && msg.document && !mediaSource(msg)) return; // Excel, Word и т. п. без подписи — не читаем
    const chatId = msg.chat.id;
    if (!SM && kind === "smeta") return send(chatId, "📋 Сметы — в отдельном боте: " + SMETA_BOT + " (пришлите фото туда).");
    if (kind === "auto" ? !canAsk(me.acc, "smeta") && !canNak(me.acc) : kind === "smeta" ? !canAsk(me.acc, "smeta") : !canNak(me.acc)) return send(chatId, "🔒 Этот раздел вам не открыт.");
    if (!(ai || (reader && kind === "smeta")) || !file) return send(chatId, "⚠️ Для чтения фото и PDF не подключён ИИ.");
    if (!(reader && kind === "smeta")) { const st = await aiState(); if (!st.ok) return send(chatId, LIMIT_MSG(st)); }
    const src = mediaSource(msg);
    if (!src) return send(chatId, "Пришлите только фото (JPG, PNG) или PDF.");
    if (src.size > 15e6) return send(chatId, "Файл слишком большой — до 15 МБ.");
    typing(chatId);
    let f;
    try { f = await file(src.id); } catch (e) { console.error("tg file:", e && e.message); return send(chatId, "⚠️ Не удалось получить файл — пришлите ещё раз."); }
    const block = src.pdf ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(f.bytes) } } : { type: "image", source: { type: "base64", media_type: src.mime, data: b64(f.bytes) } };
    const cap = String(msg.caption || "").replace(/^\/\S+\s*/, "").trim();
    const m = meterNew();
    try {
      // без подписи-команды: накладная поставщика или список товаров — определяет ИИ
      if (kind === "auto") {
        const j = await ai.json({ system: "Look at the image/PDF. Is it a supplier invoice (накладная, счёт-фактура, hisob-faktura: a seller's document with prices and totals) — \"invoice\"; a list of goods/materials to price (request, list, estimate, handwritten list) — \"list\"; or something else — \"other\". Reply with JSON only: {\"type\":\"invoice\"|\"list\"|\"other\"}", content: [block, { type: "text", text: cap || "?" }], maxTokens: 300, meter: m.fn });
        const t = j && j.type;
        kind = t === "invoice" && canNak(me.acc) ? "nak" : t === "list" && canAsk(me.acc, "smeta") ? "smeta" : t === "invoice" && canAsk(me.acc, "smeta") ? "smeta" : t === "list" && canNak(me.acc) ? "nak" : null;
        if (!SM && kind === "smeta") return send(chatId, t === "list" ? "📋 Это список товаров — для сметы пришлите фото в " + SMETA_BOT + "." : "На фото не найдена накладная.", { reply_to_message_id: msg.message_id });
        if (!kind) return send(chatId, "На фото не найден список товаров или накладная.\nДля сметы подпишите фото <code>/smeta</code>, для накладной — <code>/nakladnoy</code>.", { reply_to_message_id: msg.message_id });
      }
      if (kind === "smeta") {
        const j = await readJson({ system: SMETA_SYS, content: [block, { type: "text", text: "Ro'yxat shu faylda." + (cap ? " Izoh: " + cap : "") }], maxTokens: 6000, meter: m.fn });
        if (!j || !Array.isArray(j.items) || !j.items.length) return send(chatId, "📋 Не удалось прочитать список — пришлите фото чётче или напишите текстом.");
        await estimate(j.items, String(j.suppliers || "") || cap, me, chatId, m);
      } else await nakladnoy(chatId, me, block, cap, m);
    } catch (e) { console.error("tg doc:", e && e.message); await send(chatId, "⚠️ Не удалось прочитать: " + esc(String((e && e.message) || e)).slice(0, 200)); }
    finally { await spend(m, me); }
  }
  async function smetaFromText(msg, me, text, meter = null) {
    const chatId = msg.chat.id;
    if (!canAsk(me.acc, "smeta")) return send(chatId, "🔒 Этот раздел вам не открыт.");
    const m = meter || meterNew();
    let items = null, hint = "";
    if (await canRead()) {
      typing(chatId);
      try { const j = await readJson({ system: SMETA_SYS, text: String(text || ""), maxTokens: 6000, meter: m.fn }); if (j && Array.isArray(j.items) && j.items.length) { items = j.items; hint = String(j.suppliers || ""); } } catch (e) { console.error("tg smeta:", e && e.message); }
    }
    if (!items) { items = parseList(text); hint = String(text || ""); }
    try { await estimate(items, hint, me, chatId, m); } finally { if (!meter) await spend(m, me); }
  }
  // позиции ↔ товары базы: сначала у названных поставщиков (по порядку), потом во всей базе; спорные — выбирает ИИ
  // постоянная память смет: что брали раньше (объекты программы), выученные «как написали → товар», правила «что у кого брать»
  async function smetaMem() {
    const [rows, objs] = await Promise.all([db.select("requests", "mode=in.(" + MATCH_MODE + "," + RULES_MODE + ")&select=id,mode,lines").catch(() => []), db.all("objects", "", "id,items").catch(() => [])]);
    const mr = rows.find((r) => r.mode === MATCH_MODE), rr = rows.find((r) => r.mode === RULES_MODE);
    const used = new Map();
    objs.forEach((o) => (Array.isArray(o.items) ? o.items : []).forEach((i) => { if (i && i.product_id) used.set(i.product_id, (used.get(i.product_id) || 0) + 1); }));
    return { map: (mr && mr.lines && mr.lines.m) || {}, rules: (rr && rr.lines && Array.isArray(rr.lines.rules) ? rr.lines.rules : []), used, mr, rr };
  }
  async function matchItems(items, hint, supId, m) {
    const [prods, sups, mem] = await Promise.all([db.all("products", "", "id,code,sku,name,brand,size,unit,cost,price,supplier_id,status"), db.all("suppliers", "", "id,name"), smetaMem()]);
    const act = prods.filter((p) => p.status !== "archive");
    const pById = new Map(act.map((p) => [p.id, p])), sById = new Map(sups.map((s) => [s.id, s]));
    const sn = new Map(sups.map((s) => [s.id, s.name]));
    let prefer = [];
    if (supId) prefer = sups.filter((s) => s.id === supId);
    else if (hint) {
      const h = " " + low(hint) + " ", ht = " " + low(C.translit(hint)) + " ";
      prefer = sups.map((s) => { const k = low(String(s.name || "")).trim(); const i = k.length >= 3 ? Math.max(h.indexOf(k), ht.indexOf(low(C.translit(k)))) : -1; return { s, i }; }).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i).map((x) => x.s);
    }
    // латиница и кириллица одинаково: «truba ppr 20» находит «Труба PPR 20 мм» (сравниваем в латинице)
    const mk = new Map(), lat = (t) => C.translit(String(t || ""));
    const actL = act.map((p) => ({ ...p, name: lat(p.name), size: lat(p.size) }));
    const matcher = (sid) => {
      if (!mk.has(sid)) { const f = C.buildMatcher(sid ? actL.filter((p) => p.supplier_id === sid) : actL); mk.set(sid, (name, code) => f(lat(name), code).map((r) => ({ ...r, p: pById.get(r.p.id) || r.p }))); }
      return mk.get(sid);
    };
    // почти одинаковые совпадения — берём товар, который чаще брали в объекты
    const pickUsed = (r) => { if (!r.length) return null; const top = r.filter((c) => c.score >= r[0].score - 0.04); return top.sort((a, b) => (mem.used.get(b.p.id) || 0) - (mem.used.get(a.p.id) || 0) || b.score - a.score)[0]; };
    const lines = items.map((it) => {
      let best = null; const cands = [];
      // 1) выучено: так уже писали, и взяли этот товар
      const lp = mem.map[mkey(it.name)] && pById.get(mem.map[mkey(it.name)][0]);
      if (lp && (!prefer.length || prefer.some((s) => s.id === lp.supplier_id))) return { it, best: { p: lp, score: 1, mem: true }, cands: [] };
      // 2) поставщики из сообщения, потом правила «что у кого брать»
      const ruleSups = mem.rules.filter((r) => r.q && hitAll(hay([it.name]), r.q)).map((r) => sById.get(r.sup)).filter(Boolean);
      const order = [...prefer, ...ruleSups.filter((s) => !prefer.some((x) => x.id === s.id))];
      for (const s of order) { const r = matcher(s.id)(it.name, it.code); const bp = pickUsed(r); if (bp && bp.score >= C.MATCH_OK) { best = { ...bp, mem: !prefer.some((x) => x.id === s.id) }; break; } cands.push(...r.slice(0, 3)); }
      if (!best) { const r = matcher("")(it.name, it.code); const bp = pickUsed(r); if (bp && bp.score >= C.MATCH_OK && !order.length) best = { ...bp, mem: (mem.used.get(bp.p.id) || 0) > 0 && bp.p.id !== (r[0] && r[0].p.id) }; else cands.push(...r.slice(0, 4)); }
      const seen = new Set();
      return { it, best, cands: cands.filter((c) => c.score >= C.MATCH_MIN && !seen.has(c.p.id) && seen.add(c.p.id)).sort((a, b) => b.score - a.score || (mem.used.get(b.p.id) || 0) - (mem.used.get(a.p.id) || 0)).slice(0, 5) };
    });
    const unclear = lines.filter((l) => !l.best && l.cands.length).slice(0, 80);
    if (unclear.length && m && (await canRead())) {
      try {
        const j = await readJson({ system: "You match requested plumbing/heating/construction goods to catalog products. For each numbered line choose the candidate that is the same product (same type, size/diameter, thread, material, power). If none fits, null. Reply with JSON only: {\"pick\":[{\"line\":0,\"cand\":0}]}", maxTokens: 2000, meter: m.fn,
          text: (prefer.length ? "Preferred suppliers (in order): " + prefer.map((s) => s.name).join(", ") + "\n\n" : "") + unclear.map((l, k) => k + ". " + l.it.name + (l.it.unit ? " (" + l.it.unit + ")" : "") + "\n" + l.cands.map((c, ci) => "   " + ci + ") " + c.p.name + (c.p.size ? " " + c.p.size : "") + " · " + (sn.get(c.p.supplier_id) || "")).join("\n")).join("\n") });
        (j && Array.isArray(j.pick) ? j.pick : []).forEach((x) => { const l = unclear[Number(x.line)]; const c = l && x.cand != null && x.cand !== "" ? l.cands[Number(x.cand)] : null; if (c) l.best = { ...c, ai: true }; });
      } catch (e) { console.error("tg match:", e && e.message); }
    }
    return { lines, prefer, sn, sups };
  }
  const UNIT = { ta: "шт", та: "шт", dona: "шт", дона: "шт", pcs: "шт", m: "м", metr: "м", метр: "м", kg: "кг" };
  const normItems = (items0) => (Array.isArray(items0) ? items0 : []).map((i) => ({ name: String((i && i.name) || "").replace(/\s+/g, " ").trim().slice(0, 200), qty: Number(i && i.qty) > 0 ? C.round2(Number(i.qty)) : 1, unit: (() => { const u = String((i && i.unit) || "").trim().toLowerCase().replace(/\.$/, ""); return UNIT[u] || u.slice(0, 12); })(), code: String((i && i.code) || "").trim().slice(0, 40), price: Number(i && i.price) > 0 ? Number(i.price) : 0 })).filter((i) => i.name).slice(0, 150);
  async function estimate(items0, hint, me, chatId, m) {
    const items = normItems(items0);
    if (!items.length) { await send(chatId, "📋 В списке не найдено товаров. Пишите по одному в строке: <code>труба PPR 20 — 50 м</code>"); return { summary: "Ro'yxat bo'sh — foydalanuvchiga yozildi." }; }
    typing(chatId);
    const M = await matchItems(items, hint, null, m);
    const fin = fin$(me.acc);
    const rows = M.lines.map((l) => { const p = l.best && l.best.p; return { l, p, qty: l.it.qty, unit: l.it.unit || (p && p.unit) || "шт", price: p ? C.round2(C.retailOf(p)) : 0, cost: p ? Number(p.cost) || 0 : 0 }; });
    const total = rows.reduce((a, r) => a + r.qty * r.price, 0), totalC = rows.reduce((a, r) => a + r.qty * r.cost, 0);
    const miss = rows.filter((r) => !r.p).length, aiN = rows.filter((r) => r.l.best && r.l.best.ai).length;
    const other = (r) => r.p && M.prefer.length && !M.prefer.some((s) => s.id === r.p.supplier_id);
    const L = ["📋 <b>Смета</b> · " + rows.length + " поз." + (M.prefer.length ? " · " + M.prefer.map((s) => esc(s.name)).join(", ") : ""), "",
      ...rows.map((r, i) => (i + 1) + ". " + (r.p ? esc(cut(r.p.name, 70)) + (r.l.best.ai ? " 🤖" : r.l.best.mem ? " 🧠" : "") : "⚠️ " + esc(cut(r.l.it.name, 70)) + " — <i>нет в базе</i>") + " — " + C.fmt(r.qty) + " " + esc(r.unit)
        + (r.p && r.price > 0 ? " × " + usd(r.price) + " = <b>" + usd(r.qty * r.price) + "</b>" : r.p ? " · цены нет" : "") + (other(r) ? " <i>(" + esc(M.sn.get(r.p.supplier_id) || "") + ")</i>" : "")),
      "", "Итого: <b>" + usd(total) + "</b>" + (fin && totalC > 0 ? "\nСебестоимость: " + usd(totalC) + " · прибыль: " + usd(total - totalC) : ""),
      rows.some((r) => r.l.best && r.l.best.mem) ? "🧠 — так брали раньше (бот запомнил)" : "",
      miss ? "⚠️ Не найдено в базе: " + miss + " — в Excel без цены, поправьте в программе" : "", aiN ? "🤖 — выбрал ИИ (" + aiN + "), проверьте" : ""].filter((x, i, a) => x !== "" || (i > 0 && a[i - 1] !== ""));
    let text = L.join("\n"); if (text.length > 4000) text = text.slice(0, 3900) + "\n… (полный список — в Excel)";
    let kb;
    if (canAsk(me.acc, "obyekt") && money$(me.acc)) {
      const row = await actNew(chatId, me, "items", { src: "smeta", items: rows.map((r) => ({ product_id: r.p ? r.p.id : null, name: r.p ? r.p.name : r.l.it.name, size: r.p ? r.p.size || "" : "", unit: r.unit, qty: r.qty, price: r.price, cost: r.cost, supplier_id: r.p ? r.p.supplier_id || null : null, q: r.l.it.name })) });
      if (row) kb = { inline_keyboard: [[{ text: "➕ Добавить в объект", callback_data: "ao:" + row.id }, { text: "🆕 Новый объект", callback_data: "ac:" + row.id }]] };
    }
    await send(chatId, text, kb ? { reply_markup: kb } : {});
    if (upload) {
      try {
        const table = [["Код", "Наименование", "Количество", "Ед. изм.", "Цена продажи", "Сумма", "Поставщик"],
          ...rows.map((r) => [r.p ? String(r.p.code || "") : "", r.p ? r.p.name : r.l.it.name, r.qty, r.unit, r.p && r.price > 0 ? r.price : "", r.p && r.price > 0 ? C.round2(r.qty * r.price) : "", r.p ? M.sn.get(r.p.supplier_id) || "" : ""])];
        const bytes = await C.tableXlsxBytes("Смета", table);
        await upload("sendDocument", { chat_id: chatId, caption: "📋 Смета — в программу: объект → «Импорт Excel»" }, { name: "Смета_" + dt(tzDate(now())).replace(/\./g, "-") + ".xlsx", bytes, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      } catch (e) { console.error("tg smeta xlsx:", e && e.message); }
    }
    return { summary: "Smeta yuborildi (Excel bilan): " + rows.length + " poz., jami " + C.round2(total) + " $" + (miss ? ", bazada topilmadi: " + miss : "") + "." };
  }
  function findSupplier(sups, text) {
    const h = " " + low(text) + " ", ht = " " + low(C.translit(text)) + " ";
    const hits = sups.map((s) => ({ s, k: low(String(s.name || "")).trim() })).filter((x) => x.k.length >= 3 && (h.includes(x.k) || ht.includes(low(C.translit(x.k)))));
    const h0 = hits.sort((a, b) => b.k.length - a.k.length)[0];
    return h0 ? h0.s : null;
  }
  async function nakladnoy(chatId, me, block, cap, m) {
    const j = await ai.json({ system: NAK_SYS, content: [block, { type: "text", text: "Nakladnoy." + (cap ? " Izoh: " + cap : "") }], maxTokens: 6000, meter: m.fn });
    const raw = normItems(j && j.items);
    if (!raw.length) return send(chatId, "🧾 Не удалось прочитать накладную — пришлите фото чётче.");
    const sups = await db.all("suppliers", "", "id,name");
    const sup = findSupplier(sups, String((j && j.supplier) || "") + " " + cap);
    const prices0 = raw.map((i) => i.price).filter((x) => x > 0).sort((a, b) => a - b);
    const cur = j.currency === "usd" ? "usd" : j.currency === "uzs" ? "uzs" : (prices0[Math.floor(prices0.length / 2)] || 0) >= 1000 ? "uzs" : "usd";
    const rate = cur === "uzs" ? findRate(cap) || (await lastRate()) : 0;
    if (cur === "uzs" && !(rate >= 1000)) return send(chatId, "Курс не найден — введите /kurs или подпишите фото «kurs 12 650».");
    const items = raw.map((i) => ({ ...i, cost: cur === "uzs" ? C.round2(i.price / rate) : C.round2(i.price) }));
    const M = await matchItems(items, "", sup ? sup.id : null, m);
    const rows = M.lines.map((l) => { const p = l.best && l.best.p; return { product_id: p ? p.id : null, name: p ? p.name : l.it.name, size: p ? p.size || "" : "", unit: l.it.unit || (p && p.unit) || "шт", qty: l.it.qty, cost: l.it.cost, price: p ? C.round2(C.retailOf(p)) || l.it.cost : l.it.cost, supplier_id: sup ? sup.id : p ? p.supplier_id || null : null, _p: !!p, _ai: !!(l.best && l.best.ai), _src: l.it.name, q: l.it.name }; });
    const tot = rows.reduce((a, r) => a + r.qty * r.cost, 0), totSrc = raw.reduce((a, i) => a + i.qty * i.price, 0);
    const jt = Number(j.total) || 0;
    const L = ["🧾 <b>Накладная</b> · " + (sup ? esc(sup.name) : "поставщик: " + esc((j && j.supplier) || "?") + " <i>(нет в базе)</i>") + (j.number ? " · №" + esc(j.number) : "") + (/^\d{4}-\d{2}-\d{2}$/.test(j.date || "") ? " · " + dt(j.date) : ""), "",
      ...rows.map((r, i) => (i + 1) + ". " + esc(cut(r.name, 70)) + (r._ai ? " 🤖" : "") + (r._p ? "" : " <i>(нет в базе — новый)</i>") + " — " + C.fmt(r.qty) + " " + esc(r.unit) + " × " + usd(r.cost) + " = <b>" + usd(r.qty * r.cost) + "</b>"),
      "", "Итого: <b>" + usd(tot) + "</b>" + (cur === "uzs" ? " (" + sum(totSrc) + ", курс " + C.fmtDot(rate) + ")" : ""),
      jt > 0 && Math.abs(jt - totSrc) > Math.max(1, jt * 0.01) ? "⚠️ Итого в накладной: " + (cur === "uzs" ? sum(jt) : usd(jt)) + " — проверьте" : "", "", "Куда вносим?"].filter((x, i, a) => x !== "" || (i > 0 && a[i - 1] !== ""));
    let text = L.join("\n"); if (text.length > 4000) text = text.slice(0, 3900) + "\n…";
    const row = await actNew(chatId, me, "items", { src: "nak", items: rows.map(({ _p, _ai, _src, ...r }) => r), supplier_id: sup ? sup.id : null, supplier: sup ? sup.name : "", debt: !!sup, number: String(j.number || "").slice(0, 40) });
    const kb = [[...(canAsk(me.acc, "obyekt") && money$(me.acc) ? [{ text: "🏠 В объект", callback_data: "ao:" + row.id }, { text: "🆕 Новый объект", callback_data: "ac:" + row.id }] : []), ...(canAsk(me.acc, "sklad") ? [{ text: "📦 На Sklad Thermo", callback_data: "aw:" + row.id }] : [])], [{ text: "❌ Отмена", callback_data: "an:" + row.id }]];
    return send(chatId, text, { reply_markup: { inline_keyboard: kb } });
  }

  // ---------- действия с подтверждением «✅» (ИИ, смета, накладная) ----------
  const ACT_TTL = 2 * 864e5, ACT_URL = "https://thermo-ai-os.vercel.app/#a=";
  async function actNew(chatId, me, kind, data) {
    return (await db.insert("requests", { mode: ACT_MODE, source: "config", lines: { tg: String(chatId), user_id: me.user.id, kind, data, exp: new Date(now().getTime() + ACT_TTL).toISOString() } }))[0] || null;
  }
  async function actGet(id, chatId, me) {
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) return null;
    const row = (await db.select("requests", "id=eq." + id + "&mode=eq." + ACT_MODE + "&select=id,lines"))[0];
    if (!row || !row.lines || String(row.lines.tg) !== String(chatId) || row.lines.user_id !== me.user.id) return null;
    if (!(Date.parse(row.lines.exp || 0) > now().getTime())) { try { await db.del("requests", "id=eq." + row.id); } catch (e) {} return null; }
    return row;
  }
  async function actSet(row, patch) {
    const lines = { ...row.lines, data: { ...(row.lines.data || {}), ...patch } };
    await db.update("requests", "id=eq." + row.id, { lines });
    return { ...row, lines };
  }
  async function actCleanup() {
    try { for (const r of await db.select("requests", "mode=eq." + ACT_MODE + "&select=id,lines")) if (!(Date.parse((r.lines && r.lines.exp) || 0) > now().getTime())) await db.del("requests", "id=eq." + r.id); } catch (e) {}
  }
  const yesNo = (id) => [{ text: "✅ Внести", callback_data: "ax:" + id }, { text: "❌ Нет", callback_data: "an:" + id }];
  const PM_UZ = { usd: "наличные $", uzs: "наличные сум", card: "карта", transfer: "перечисление" };
  async function proposePay(chatId, me, a) {
    const o = /^[0-9a-f-]{36}$/i.test(String(a.object_id || "")) ? (await db.select("objects", "id=eq." + a.object_id + "&select=id,name,client"))[0] : null;
    if (!o) return "Obyekt topilmadi — avval find_objects bilan id ni top.";
    const v = Number(a.amount);
    if (!(v > 0)) return "Summa noto'g'ri.";
    const cur = a.currency === "uzs" ? "uzs" : "usd";
    const method = a.method === "card" ? "card" : a.method === "transfer" ? "transfer" : cur;
    const rate = cur === "uzs" ? (Number(a.rate) >= 1000 ? Number(a.rate) : await lastRate()) : 0;
    const usdAmt = cur === "usd" ? C.round2(v) : rate >= 1000 ? C.round2(v / rate) : 0;
    if (!usdAmt) return "Kurs topilmadi — foydalanuvchidan kursni so'ra.";
    const row = await actNew(chatId, me, "pay", { object_id: o.id, name: o.name || "", v, cur, m: method, rate });
    await send(chatId, "💳 <b>Оплата</b> · " + esc(o.name || "—") + (o.client ? " (" + esc(o.client) + ")" : "") + "\n<b>" + (cur === "uzs" ? sum(v) + "</b> ≈ " + usd(usdAmt) + " (курс " + C.fmtDot(rate) + ")" : usd(v) + "</b>") + " · " + PM_UZ[method] + "\nВнести?", { reply_markup: { inline_keyboard: [yesNo(row.id)] } });
    return "Tasdiqlash kartochkasi yuborildi: " + (o.name || "") + ", " + (cur === "uzs" ? v + " so'm" : v + " $") + ". Foydalanuvchi ✅ bosishi kerak.";
  }
  async function proposeDeliv(chatId, me, a) {
    const data = await loadData(["objects"]);
    const o = data.objects.find((x) => x.id === a.object_id);
    if (!o) return "Obyekt topilmadi — avval deliveries yoki find_objects.";
    const no = Number(a.batch_no) || 0;
    const pend = pendingItems(o).filter((i) => !no || (Number(i.batch_no) || 1) === no);
    if (!pend.length) return "Bu obyektda yetkazilmagan tovar yo'q.";
    const row = await actNew(chatId, me, "dlv", { object_id: o.id, name: o.name || "", no });
    await send(chatId, "🚚 <b>" + esc(o.name || "—") + "</b>" + (no ? " · " + no + "-я поставка" : "") + " — отметить доставленным? " + pend.length + " поз.:\n" + pend.slice(0, 12).map((i) => "• " + esc(cut(i.name, 60)) + " — " + C.fmt(Number(i.qty) || 0) + " " + esc(i.unit || "шт")).join("\n") + (pend.length > 12 ? "\n…" : ""), { reply_markup: { inline_keyboard: [[{ text: "✅ Доставлено", callback_data: "ax:" + row.id }, { text: "❌ Нет", callback_data: "an:" + row.id }]] } });
    return "Tasdiqlash kartochkasi yuborildi (" + pend.length + " poz.). Foydalanuvchi ✅ bosishi kerak.";
  }
  function itemsConfirm(row, me) {
    const d = row.lines.data || {}, items = d.items || [];
    const sale = items.reduce((a, i) => a + (Number(i.qty) || 0) * (Number(i.price) || 0), 0), cost = items.reduce((a, i) => a + (Number(i.qty) || 0) * (Number(i.cost) || 0), 0);
    if (d.target === "wh") {
      return { text: "📦 <b>Приход на Sklad Thermo</b> · " + items.length + " поз." + (d.supplier ? " · " + esc(d.supplier) : "") + "\nСебестоимость: <b>" + usd(cost) + "</b>" + (d.supplier_id ? "\nДолг поставщику: " + (d.debt ? "<b>запишется</b> (+" + usd(cost) + ")" : "не записывается") : "") + "\nВнести?",
        reply_markup: { inline_keyboard: [yesNo(row.id), ...(d.supplier_id ? [[{ text: d.debt ? "💳 Не записывать в долг" : "💳 Записать в долг", callback_data: "ad:" + row.id }]] : [])] } };
    }
    const noPrice = items.filter((i) => !(Number(i.price) > 0)).length;
    if (d.newObj && !d.object_id) return { text: "🆕 <b>Новый объект: " + esc(d.newObj.name) + "</b>" + (d.newObj.client ? "\nКлиент: " + esc(d.newObj.client) : "") + (d.newObj.phone ? " · " + esc(d.newObj.phone) : "") + (d.newObj.address ? "\nАдрес: " + esc(d.newObj.address) : "") + "\n1-я поставка: " + items.length + " поз. · продажа <b>" + usd(sale) + "</b>" + (fin$(me.acc) && cost > 0 ? " · себестоимость " + usd(cost) : "") + (noPrice ? "\n⚠️ Без цены: " + noPrice : "") + "\nОбъект будет создан черновиком. Создать?",
      reply_markup: { inline_keyboard: [[{ text: "✅ Создать", callback_data: "ax:" + row.id }, { text: "❌ Нет", callback_data: "an:" + row.id }], [{ text: "✏️ Изменить название", callback_data: "ac:" + row.id }]] } };
    return { text: "🏠 <b>" + esc(d.object_name || "—") + "</b> — новая поставка: " + items.length + " поз.\nПродажа: <b>" + usd(sale) + "</b>" + (fin$(me.acc) && cost > 0 ? " · себестоимость " + usd(cost) : "") + (noPrice ? "\n⚠️ Без цены: " + noPrice + " — поправьте в программе" : "") + "\nВнести?",
      reply_markup: { inline_keyboard: [yesNo(row.id), [{ text: "⬅️ Другой объект", callback_data: "ao:" + row.id }]] } };
  }
  const objBtn = (o) => cut((o.name || "—") + (o.client ? " · " + o.client : ""), 60);
  async function actObjSearch(msg, rq, me) {
    const chatId = msg.chat.id;
    const link = (rq.entities || []).map((e) => e.url || "").find((u) => u.startsWith(ACT_URL));
    const row = await actGet(link && link.slice(ACT_URL.length), chatId, me);
    if (!row) return send(chatId, "⌛️ Запрос устарел — пришлите заново.");
    const data = await loadData(["objects"]);
    const list = data.objects.filter((o) => hitAll(hay([o.name, o.client, o.phone, o.master, o.address]), msg.text || "")).slice(0, 8);
    if (!list.length) return send(chatId, "🔍 По «" + esc(msg.text || "") + "» объект не найден.", { reply_markup: { inline_keyboard: [[{ text: "🔍 Искать снова", callback_data: "aq:" + row.id }]] } });
    await actSet(row, { cands: list.map((o) => o.id) });
    return send(chatId, OBJ_PICK_MARK + ":", { reply_markup: { inline_keyboard: [...list.map((o, i) => [{ text: objBtn(o), callback_data: "as:" + row.id + ":" + i }]), [{ text: "🔍 Искать снова", callback_data: "aq:" + row.id }]] } });
  }
  // выучить: «как написали» → какой товар взяли (после «✅» — человек согласился с выбором)
  async function learn(items) {
    try {
      const add = (items || []).filter((i) => i && i.product_id && i.q && mkey(i.q));
      if (!add.length) return;
      const row = (await db.select("requests", "mode=eq." + MATCH_MODE + "&select=id,lines&limit=1"))[0];
      const m = { ...((row && row.lines && row.lines.m) || {}) }, day = tzDate(now());
      add.forEach((i) => { const k = mkey(i.q), o = m[k]; m[k] = [i.product_id, o && o[0] === i.product_id ? (Number(o[1]) || 0) + 1 : 1, day]; });
      const keys = Object.keys(m);
      if (keys.length > 4000) keys.sort((a, b) => String(m[a][2]).localeCompare(String(m[b][2]))).slice(0, keys.length - 4000).forEach((k) => delete m[k]);
      if (row) await db.update("requests", "id=eq." + row.id, { lines: { ...row.lines, m } }); else await db.insert("requests", { mode: MATCH_MODE, source: "config", lines: { m } });
    } catch (e) { console.error("tg learn:", e && e.message); }
  }
  async function itemsToObject(d, me) {
    const day = tzDate(now()), at = now().toISOString();
    const mkIt = (no) => (d.items || []).filter((i) => Number(i.qty) > 0).map((i) => ({ id: crypto.randomUUID(), product_id: i.product_id || null, name: i.name, size: i.size || "", unit: i.unit || "шт", qty: Number(i.qty), price: Number(i.price) || 0, cost: Number(i.cost) || 0, supplier_id: i.supplier_id || null,
      source_text: d.src === "nak" ? "Telegram: накладная" + (d.number ? " №" + d.number : "") : "Telegram: смета", confidence: 100, batch_no: no, batch_date: day, manual: true, shipped: false, added_at: at }));
    let o, no, add;
    if (d.newObj && !d.object_id) {
      // новый объект — сразу с позициями (черновик: склад не трогается, как в программе)
      add = mkIt(1); no = 1;
      if (!add.length) throw new Error("нет позиций");
      o = (await db.insert("objects", { name: d.newObj.name, client: d.newObj.client || "", phone: d.newObj.phone || "", address: d.newObj.address || "", manager: me.name, status: "draft", items: add }))[0];
      if (!o) throw new Error("объект не создан");
      try { await db.insert("audit_log", { action: "Создан объект", entity: "object:" + (o.name || ""), detail: "из сметы Telegram · позиций: " + add.length, user_name: me.name, role: "telegram", ts: at }); } catch (e) {}
    } else {
      o = (await db.select("objects", "id=eq." + d.object_id + "&select=id,name,items"))[0];
      if (!o) throw new Error("объект не найден");
      const cur = Array.isArray(o.items) ? o.items : [];
      const nos = cur.map((i) => Number(i && i.batch_no) || 1); no = (nos.length ? Math.max(...nos) : 0) + 1;
      add = mkIt(no);
      if (!add.length) throw new Error("нет позиций");
      await db.update("objects", "id=eq." + o.id, { items: [...cur, ...add] });
    }
    const sale = add.reduce((a, i) => a + i.qty * i.price, 0);
    try { await db.insert("audit_log", { action: "Новая поставка", entity: "object:" + (o.name || ""), detail: "поставка №" + no + ", позиций: " + add.length + ", на сумму " + C.fmt2(sale) + " · Telegram (" + (d.src === "nak" ? "накладная" : "смета") + ")", user_name: me.name, role: "telegram", ts: at }); } catch (e) {}
    await learn(d.items);
    return { no, n: add.length, name: o.name || "", sale, id: o.id, isNew: !!d.newObj && !d.object_id };
  }
  async function actNewObj(msg, rq, me) {
    const chatId = msg.chat.id;
    const link = (rq.entities || []).map((e) => e.url || "").find((u) => u.startsWith(ACT_URL));
    const row = await actGet(link && link.slice(ACT_URL.length), chatId, me);
    if (!row) return send(chatId, "⌛️ Запрос устарел — пришлите смету заново.");
    if (!(canAsk(me.acc, "obyekt") && money$(me.acc))) return send(chatId, "🔒 Этот раздел вам не открыт.");
    const no = parseNewObj(msg.text);
    if (!no.name) return send(chatId, "Напишите название объекта: <code>Юнусабад 5-кв, Гульнора, 90 123 45 67</code>");
    const r2 = await actSet(row, { newObj: no, object_id: null, target: "obj" });
    const v = itemsConfirm(r2, me);
    return send(chatId, v.text, { reply_markup: v.reply_markup });
  }
  // ---- правила «что у кого брать» (постоянная память) ----
  const isTeach = (t) => /^\s*(\/eslab|eslab\s*qol|эслаб\s*қол|запомни|doim|har\s*doim|доим|ҳар\s*доим|всегда)/i.test(String(t || ""));
  async function rulesRow() { return (await db.select("requests", "mode=eq." + RULES_MODE + "&select=id,lines&limit=1"))[0] || null; }
  async function rulesList(chatId, me, head = "") {
    const row = await rulesRow(), rules = (row && row.lines && row.lines.rules) || [];
    const sups = new Map((await db.all("suppliers", "", "id,name")).map((x) => [x.id, x.name]));
    const text = (head ? head + "\n\n" : "") + (rules.length ? "🧠 <b>Какой товар у какого поставщика</b>\n\n" + rules.map((r, i) => (i + 1) + ". " + esc(r.q) + " → <b>" + esc(sups.get(r.sup) || "?") + "</b>" + (r.by ? " <i>(" + esc(r.by) + ")</i>" : "")).join("\n")
      : "🧠 Правил нет. Например: <code>запомни: труба PPR — Akfa, насос — Wilo</code>") + "\n\nКроме того, бот запоминает, какой товар чаще берут по объектам в программе, и сметы, которые вы подтвердили.";
    const kb = rules.slice(0, 30).map((r, i) => [{ text: cut("❌ " + (i + 1) + ". " + r.q, 50), callback_data: "rx:" + r.id }]);
    return send(chatId, text, kb.length ? { reply_markup: { inline_keyboard: kb } } : {});
  }
  async function teachRule(msg, me, text) {
    const chatId = msg.chat.id;
    if (!canAsk(me.acc, "smeta")) return send(chatId, "🔒 Этот раздел вам не открыт.");
    const body = String(text).replace(/^\s*\/eslab\S*\s*/i, "").trim();
    const sups = await db.all("suppliers", "", "id,name");
    let pairs = null;
    if (await canRead()) { const m = meterNew(); try { const j = await readJson({ system: "The user tells which supplier to use for which goods. Extract rules. Reply with JSON only: {\"rules\":[{\"match\":\"short key words of the goods as written (1–3 words, e.g. 'PPR truba', 'nasos')\",\"supplier\":\"supplier name as written\"}]}", text: body, maxTokens: 600, meter: m.fn }); if (j && Array.isArray(j.rules)) pairs = j.rules; } catch (e) {} await spend(m, me); }
    if (!pairs) pairs = body.replace(/^(eslab\s*qol|запомни|har\s*doim|doim|всегда)\s*[:,-]?\s*/i, "").split(/[;,\n]+/).map((x) => { const mm = /^(.*?)\s*[—–:-]+\s*(.+?)(?:\s*(?:dan|дан|от|у))?\s*$/i.exec(x.trim()); return mm ? { match: mm[1], supplier: mm[2] } : null; }).filter(Boolean);
    const ok = [], bad = [];
    pairs.forEach((p) => { const q = String((p && p.match) || "").replace(/^(eslab\s*qol|doim|har\s*doim)\s*[:,-]?\s*/i, "").trim().slice(0, 60); const s0 = findSupplier(sups, String((p && p.supplier) || "")); if (q && s0) ok.push({ id: Math.random().toString(36).slice(2, 10), q, sup: s0.id, by: me.name, at: now().toISOString() }); else if (p && p.supplier) bad.push(String(p.supplier)); });
    if (!ok.length) return send(chatId, "Не понял. Например: <code>запомни: труба PPR — Akfa, насос — Wilo</code>" + (bad.length ? "\n⚠️ Нет в базе поставщик: " + esc(bad.join(", ")) : ""));
    const row = await rulesRow();
    const old = ((row && row.lines && row.lines.rules) || []).filter((r) => !ok.some((n) => low(n.q) === low(r.q)));
    const lines = { rules: [...old, ...ok].slice(-200) };
    if (row) await db.update("requests", "id=eq." + row.id, { lines }); else await db.insert("requests", { mode: RULES_MODE, source: "config", lines });
    try { await db.insert("audit_log", { action: "Telegram: правило смет", entity: "smeta", detail: ok.map((r) => r.q + " → " + (sups.find((x) => x.id === r.sup) || {}).name).join("; "), user_name: me.name, role: "telegram", ts: now().toISOString() }); } catch (e) {}
    return rulesList(chatId, me, "✅ Запомнил: " + ok.map((r) => esc(r.q) + " → " + esc((sups.find((x) => x.id === r.sup) || {}).name || "")).join(", ") + (bad.length ? "\n⚠️ Нет в базе поставщик: " + esc(bad.join(", ")) : ""));
  }
  async function ruleDel(cq, me, rid, ans, edit) {
    if (!canAsk(me.acc, "smeta")) return ans("Этот раздел вам не открыт", true);
    const row = await rulesRow(); if (!row) return ans();
    const rules = ((row.lines && row.lines.rules) || []).filter((r) => r.id !== rid);
    await db.update("requests", "id=eq." + row.id, { lines: { ...row.lines, rules } });
    await edit("🗑 Правило удалено. Осталось: " + rules.length + " — /qoidalar");
    return ans("Удалено");
  }
  async function itemsToWh(d, me) {
    const day = tzDate(now());
    let n = 0, cost = 0;
    for (const i of d.items || []) {
      const q = Number(i.qty) || 0, c = Number(i.cost) || 0;
      if (!(q > 0)) continue;
      const ex = i.product_id ? await db.select("warehouse", "product_id=eq." + i.product_id + "&select=id,qty")
        : (await db.select("warehouse", "name=eq." + encodeURIComponent(i.name) + "&select=id,qty,product_id,size")).filter((w) => !w.product_id && !String(w.size || ""));
      if (ex[0]) await db.update("warehouse", "id=eq." + ex[0].id, { qty: C.round2((Number(ex[0].qty) || 0) + q), cost: c, price: Number(i.price) || 0, ...(i.supplier_id ? { supplier_id: i.supplier_id } : {}) });
      else await db.insert("warehouse", { product_id: i.product_id || null, name: i.name, qty: q, cost: c, price: Number(i.price) || 0, unit: i.unit || "шт", size: "", supplier_id: i.supplier_id || null });
      await db.insert("wh_moves", { product_id: i.product_id || null, name: i.name, qty: q, dir: "in", object_id: null, object_name: null, op_date: day, user_name: me.name, note: "приход (Telegram, накладная" + (d.number ? " №" + d.number : "") + ")" });
      if (d.debt && i.supplier_id) await db.insert("finance_ops", { type: "wh_purchase", object_id: null, supplier_id: i.supplier_id, product_id: i.product_id || null, product_name: i.name, unit: i.unit || "шт", qty: q, cost_amount: C.round2(q * c), amount: C.round2(q * c), op_date: day, note: "Telegram: накладная" + (d.number ? " №" + d.number : ""), user: me.name });
      n++; cost += q * c;
    }
    try { await db.insert("audit_log", { action: "Склад: приход (Telegram)", entity: "warehouse", detail: "позиций: " + n + ", себест. " + C.fmt2(cost) + (d.supplier ? ", поставщик " + d.supplier + (d.debt ? " (в долг)" : "") : ""), user_name: me.name, role: "telegram", ts: now().toISOString() }); } catch (e) {}
    return { n, cost };
  }
  async function actCallback(cq, me, act, id, n2, ans, edit) {
    const chatId = cq.message.chat.id;
    const row = await actGet(id, chatId, me);
    if (!row) { await edit("⌛️ Этот запрос устарел или уже выполнен."); return ans(); }
    const d = row.lines.data || {}, kind = row.lines.kind;
    const objOk = canAsk(me.acc, "obyekt") && money$(me.acc);
    if (act === "an") { await db.del("requests", "id=eq." + row.id); await edit("❌ Отменено."); return ans(); }
    if (act === "ao") {
      if (!objOk) return ans("Этот раздел вам не открыт", true);
      const data = await loadData(["objects"]);
      const list = data.objects.filter((o) => C.isLive(o) && o.status !== "closed").sort((a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || ""))).slice(0, 8);
      await actSet(row, { cands: list.map((o) => o.id) });
      await send(chatId, OBJ_PICK_MARK + " — " + (d.items || []).length + " поз.:", { reply_markup: { inline_keyboard: [...list.map((o, i) => [{ text: objBtn(o), callback_data: "as:" + row.id + ":" + i }]), [{ text: "🔍 Поиск", callback_data: "aq:" + row.id }]] } });
      return ans();
    }
    if (act === "ac") {
      if (!objOk) return ans("Этот раздел вам не открыт", true);
      await send(chatId, NEWOBJ_MARK + ': <a href="' + ACT_URL + row.id + '">название, клиент, телефон (через запятую)</a>\nНапример: <code>Юнусабад 5-кв, Гульнора, 90 123 45 67</code>', { reply_markup: { force_reply: true, input_field_placeholder: "Название, клиент, телефон" } });
      return ans();
    }
    if (act === "aq") { await send(chatId, OBJ_PICK_MARK + ": <a href=\"" + ACT_URL + row.id + "\">напишите название объекта, клиента или телефон</a>", { reply_markup: { force_reply: true, input_field_placeholder: "например: Юнусабад" } }); return ans(); }
    if (act === "as") {
      if (!objOk) return ans("Этот раздел вам не открыт", true);
      const oid = (d.cands || [])[Number(n2)];
      const o = oid && (await db.select("objects", "id=eq." + oid + "&select=id,name"))[0];
      if (!o) return ans("Объект не найден", true);
      const r2 = await actSet(row, { object_id: o.id, object_name: o.name || "", target: "obj", newObj: null });
      const v = itemsConfirm(r2, me); await edit(v.text, v.reply_markup); return ans();
    }
    if (act === "aw") {
      if (!canAsk(me.acc, "sklad")) return ans("Этот раздел вам не открыт", true);
      const r2 = await actSet(row, { target: "wh" });
      const v = itemsConfirm(r2, me); await send(chatId, v.text, { reply_markup: v.reply_markup }); return ans();
    }
    if (act === "bt" || act === "ba" || act === "bp") {
      if (!canAsk(me.acc, "kassa")) return ans("Этот раздел вам не открыт", true);
      const it = d.items || [], allOn = it.every((x) => x.on), k = Number(n2);
      if (act === "bp" && k === (Number(d.page) || 0)) return ans();
      const r2 = await actSet(row, act === "bp" ? { page: k } : { items: it.map((x, i) => (act === "ba" ? { ...x, on: !allOn } : i === k ? { ...x, on: !x.on } : x)) });
      const v = bulkView(r2); await edit(v.text, v.reply_markup); return ans();
    }
    if (act === "ad") { const r2 = await actSet(row, { debt: !d.debt }); const v = itemsConfirm(r2, me); await edit(v.text, v.reply_markup); return ans(!d.debt ? "Запишется в долг" : "В долг не запишется"); }
    if (act !== "ax") return ans();
    if (kind === "bulk" && !canAsk(me.acc, "kassa")) return ans("Этот раздел вам не открыт", true);
    if ((kind === "pay" && !objOk) || (kind === "dlv" && !canAsk(me.acc, "dostavka")) || (kind === "items" && (d.target === "wh" ? !canAsk(me.acc, "sklad") : !objOk))) return ans("Этот раздел вам не открыт", true);
    if (kind === "items" && d.target !== "wh" && !d.object_id && !(d.newObj && d.newObj.name)) return ans("Сначала выберите объект", true);
    const gone = await db.del("requests", "id=eq." + row.id);
    if (!gone || !gone.length) return ans("Уже выполнено", true);
    try {
      if (kind === "pay") {
        const o = (await db.select("objects", "id=eq." + d.object_id + "&select=id,name"))[0];
        if (!o) { await edit("Объект не найден (удалён)."); return ans(); }
        const usdAmt = d.cur === "usd" ? C.round2(d.v) : C.round2(d.v / d.rate);
        const pay = { method: d.m, cur: d.cur, usd: d.cur === "usd" ? d.v : "", uzs: d.cur === "uzs" ? d.v : "", rate: d.cur === "uzs" ? d.rate : "" };
        const op = (await db.insert("finance_ops", { type: "client_payment", object_id: o.id, ...C.payPatch(pay, "client_payment", false), op_date: tzDate(now()), note: "Telegram (AI)", user: me.name, user_name: me.name }))[0];
        const amt = d.cur === "uzs" ? sum(d.v) + " (" + usd(usdAmt) + ")" : usd(d.v);
        try { await db.insert("audit_log", { action: "Telegram: оплата клиента", entity: "object:" + (o.name || ""), detail: amt.replace(/so'm/g, "сум") + " · " + PM_UZ[d.m] + " · " + me.name, user_name: me.name, role: "telegram", ts: now().toISOString() }); } catch (e) {}
        await edit("✅ <b>Оплата внесена</b> · " + esc(o.name || "") + "\n" + amt + " · " + PM_UZ[d.m] + " · " + dt(tzDate(now())) + "\nВнёс: " + esc(me.name), { inline_keyboard: [[...(op && op.id ? [{ text: "↩️ Отменить", callback_data: "undo:" + op.id }] : []), { text: "⬅️ К объекту", callback_data: "o:" + o.id }]] });
        return ans("Kiritildi");
      }
      if (kind === "bulk") {
        await ans("Вношу…");
        const r = await bulkDo(d, me);
        await edit("✅ <b>Внесено в программу: " + r.n + "</b> · " + usd(r.tot) + (r.skip ? "\n(пропущено " + r.skip + ": уже внесены или нет курса)" : "") + "\nВнёс: " + esc(me.name) + "\nОтменить — в программе (Финансы).");
        return;
      }
      if (kind === "dlv") {
        const n = await delivDo({ id: d.object_id }, Number(d.no) || 0, me);
        await edit(n ? "✅ <b>Доставлено</b> · " + esc(d.name || "") + " — " + n + " поз. · " + esc(me.name) : "Всё уже отмечено.");
        return ans(n ? "Belgilandi" : "");
      }
      if (kind === "items" && d.target === "wh") {
        const r = await itemsToWh(d, me);
        await learn(d.items);
        await edit("✅ <b>Внесено на Sklad Thermo</b> · " + r.n + " поз. · " + usd(r.cost) + (d.supplier ? "\n" + esc(d.supplier) + (d.debt && d.supplier_id ? " — записано в долг" : "") : "") + "\nВнёс: " + esc(me.name));
        return ans("Kiritildi");
      }
      if (kind === "items") {
        const r = await itemsToObject(d, me);
        const zo = ZKON && canOrder(me, await zkCfg()) ? [[{ text: "📤 Заказ поставщикам", callback_data: "wz:" + r.id + ":" + r.no }]] : [];
        await edit("✅ <b>" + esc(r.name) + "</b> — " + (r.isNew ? "создан новый объект (черновик), " : "") + r.no + "-я поставка: " + r.n + " поз. · " + usd(r.sale) + "\nВнёс: " + esc(me.name), { inline_keyboard: [...zo, [{ text: "⬅️ К объекту", callback_data: "o:" + r.id }]] });
        return ans("Kiritildi");
      }
      return ans();
    } catch (e) {
      console.error("tg act:", e && e.message);
      await edit("⚠️ Не записано: " + esc(String((e && e.message) || e)).slice(0, 300));
      return ans("Xato", true);
    }
  }
  // ---------- память групп: поиск для ИИ («что прислал Water Pro 23-го?») ----------
  // руководитель — все группы обоих ботов; остальные — только группы кассы, где сами состоят
  async function grpSearch(a, me) {
    const boss = !!(me.acc && me.acc.base === "boss");
    const f = [];
    if (!boss) {
      const cf = await cfg(), mine = [];
      for (const g of cf.allowed) {
        try { const m = await tg("getChatMember", { chat_id: g.id, user_id: Number(me.tg) }); if (m && ["creator", "administrator", "member", "restricted"].includes(m.status)) mine.push(String(g.id)); } catch (e) {}
      }
      if (!mine.length) return "Siz bot guruhlarining a'zosi emassiz — ko'rsatadigan xabar yo'q.";
      f.push(...(unified ? [] : ["bot=eq.tg"]), "chat_id=in.(" + mine.join(",") + ")");
    }
    const clean = (w) => String(w || "").replace(/[(),.*:"'\\%]+/g, " ").trim();
    const day = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) ? d : "");
    if (day(a.from)) f.push("at=gte." + encodeURIComponent(a.from + "T00:00:00+05:00"));
    if (day(a.to)) f.push("at=lt." + encodeURIComponent(new Date(Date.parse(a.to + "T00:00:00+05:00") + 864e5).toISOString()));
    if (/^(text|photo|document|voice|video|audio|sticker|location|contact)$/.test(String(a.kind || ""))) f.push("kind=eq." + a.kind);
    if (clean(a.group)) f.push("chat_title=ilike." + encodeURIComponent("*" + clean(a.group) + "*"));
    if (clean(a.from_name)) f.push("from_name=ilike." + encodeURIComponent("*" + clean(a.from_name) + "*"));
    const words = clean(a.query).split(/\s+/).filter((w) => w.length > 1).slice(0, 6);
    if (words.length) {
      const one = (w) => { const vs = [...new Set([w, C.translit(w)])].map((v) => "*" + v + "*"); return "or(" + vs.flatMap((v) => ["text.ilike." + v, "note.ilike." + v, "file_name.ilike." + v, "from_name.ilike." + v, "chat_title.ilike." + v]).join(",") + ")"; };
      f.push("and=" + encodeURIComponent("(" + words.map(one).join(",") + ")"));
    }
    const lim = Math.min(60, Math.max(1, Number(a.limit) || 30));
    const rows = await db.select("bot_messages", "select=bot,chat_id,chat_title,msg_id,at,from_name,kind,text,file_name,note&order=at.desc&limit=" + lim + (f.length ? "&" + f.join("&") : ""));
    if (!rows.length) return "Topilmadi." + (words.length ? " Boshqa so'z yoki yozuvda (lotin/kirill) qidirib ko'ring." : "") + " Eslatma: bot guruh xabarlarini 16.12.2026 dan eslay boshlagan (undan oldingilardan faqat summali xabarlar va nakladnoylar bor).";
    const titles = {};
    rows.forEach((r) => { if (r.chat_title) titles[r.chat_id] = r.chat_title; });
    const KIND = { photo: "📷", document: "📄", voice: "🎤", video: "🎬", audio: "🎵", sticker: "🙂", location: "📍", contact: "👤", other: "•" };
    const link = (r) => (String(r.chat_id).startsWith("-100") ? " https://t.me/c/" + String(r.chat_id).slice(4) + "/" + r.msg_id : "");
    const fmt = (iso) => { const d = new Date(Date.parse(iso) + 5 * 36e5).toISOString(); return d.slice(8, 10) + "." + d.slice(5, 7) + "." + d.slice(0, 4) + " " + d.slice(11, 16); };
    const out = rows.map((r) => [fmt(r.at), "«" + (titles[r.chat_id] || r.chat_title || (r.bot === "zakaz" ? "postavka guruhi" : "guruh")) + "»", (r.from_name || "?") + ":",
      (KIND[r.kind] || "") + (r.file_name ? " " + r.file_name : ""), cut(r.text || "", 400), r.note ? "[" + cut(r.note, 600) + "]" : "", link(r)].filter(Boolean).join(" "));
    return cut((rows.length === lim ? "Eng yangi " + lim + " ta (ko'proq bo'lishi mumkin — sanani toraytiring):\n" : rows.length + " ta topildi:\n") + out.join("\n"), 9000);
  }
  // ---------- «что из группы не внесено»: сообщения с суммой → сверка с программой → ✅ всё сразу ----------
  async function queueAdd(chat, msg, text) {
    try { await db.insert("requests", { mode: QUEUE_MODE, source: "config", lines: { chat: String(chat.id), title: chat.title || "", msg: msg.message_id, date: tgDate(msg.date), from: nameOf(msg.from), text: String(text).slice(0, 500) } }); }
    catch (e) { console.error("tg queue:", e && e.message); }
  }
  // курс на дату: последняя операция программы с курсом не позже этого дня
  async function rateAt(day) {
    if (day >= tzDate(now())) return lastRate(); // сегодня — действующий курс (/kurs)
    // курс записан текстом: «… сум × курс 12 000» (отдельной колонки в базе нет)
    try {
      const rows = await db.select("finance_ops", "select=reason,op_date&reason=ilike.*" + encodeURIComponent("курс") + "*&op_date=lte." + day + "&order=op_date.desc,created_at.desc&limit=20");
      for (const r of rows) { const m = /курс\s*([\d\s\u00a0\u202f.,]+)/.exec(r.reason || ""); const v = m ? toNum(m[1].trim()) : 0; if (v >= 1000) return v; }
    } catch (e) {}
    return lastRate();
  }
  const BULK_MAX = 400;
  // list: [{ chat, msg, date, from, text }] → кандидаты, которых нет в программе
  async function unentered(list) {
    const [done, ops] = await Promise.all([db.all("audit_log", "action=eq." + LOG_MODE, "entity"), db.all("finance_ops", "type=in.(company_expense,company_income)", "*")]);
    const keys = new Set(done.map((r) => r.entity));
    const seen = new Set(), out = [];
    for (const q of list) {
      const key = "tg:" + q.chat + ":" + q.msg;
      if (keys.has(key) || seen.has(key)) continue;
      seen.add(key);
      const p = moneyLike(slashText(q.text));
      if (!p) continue;
      const type = p.dir === "i" ? "company_income" : "company_expense";
      // в программе уже есть такая же сумма в тот же день (внесли вручную)? — сумы: по сумме в сумах или $ × курс
      const dup = ops.some((x) => {
        if (x.type !== type || String(x.op_date || "").slice(0, 10) !== q.date) return false;
        if (p.cur !== "uzs") return Math.abs((Number(x.amount) || 0) - p.v) < 0.01;
        if (String(x.pay_currency || "").toUpperCase() === "UZS" && Number(x.pay_amount) > 0) return Math.abs(Number(x.pay_amount) - p.v) < 1;
        const r = Number(x.pay_rate) || 0;
        if (r >= 1000) return Math.abs((Number(x.amount) || 0) * r - p.v) <= Math.max(1000, p.v * 0.01);
        return new RegExp("(^|\\D)" + C.fmt(p.v).replace(/\s/g, "[\\s\\u00a0\\u202f.,]?") + "(\\D|$)").test(String(x.reason || "") + " " + String(x.note || ""));
      });
      out.push({ chat: q.chat, msg: q.msg, date: q.date, from: q.from || "", text: String(q.text).slice(0, 300), v: p.v, cur: p.cur, dir: p.dir, cat: p.cat, method: p.method, rate: p.rate || 0, dup, on: !dup });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || Number(a.msg) - Number(b.msg));
  }
  // список по страницам (по 15 — сообщение Telegram не длиннее 4096 знаков); отметки и «✅» — на все страницы сразу
  const BULK_PAGE = 15;
  function bulkView(row) {
    const d = row.lines.data || {}, it = d.items || [];
    const pages = Math.max(1, Math.ceil(it.length / BULK_PAGE)), pg = Math.min(pages - 1, Math.max(0, Number(d.page) || 0));
    const a = pg * BULK_PAGE, part = it.slice(a, a + BULK_PAGE);
    const on = it.filter((x) => x.on);
    const tot = on.reduce((t, x) => { t[x.cur] = (t[x.cur] || 0) + x.v; return t; }, {});
    const L = ["📋 <b>Не внесено в программу</b> · с " + dt(d.from) + " · <b>" + it.length + "</b>" + (pages > 1 ? " · стр. " + (pg + 1) + "/" + pages : ""), "",
      ...part.map((x, k) => (a + k + 1) + ". " + (x.on ? "☑" : "☐") + " " + dt(x.date).slice(0, 5) + " · " + (x.dir === "i" ? "💰" : "💸") + " " + esc(((x.dir === "i" ? incCats() : expCats())[x.cat]) || "") + " · <b>" + (x.cur === "uzs" ? sum(x.v) : usd(x.v)) + "</b> · " + esc(cut(x.from, 18)) + " — <i>" + esc(cut(slashText(x.text).replace(/\s+/g, " "), 55)) + "</i>" + (x.dup ? " ⚠️ <i>в программе есть похожая</i>" : "")),
      "", "Отмечено: <b>" + on.length + "</b>" + (on.length ? " (" + [tot.uzs ? sum(tot.uzs) : "", tot.usd ? usd(tot.usd) : ""].filter(Boolean).join(" + ") + ") — после ✅ всё попадёт в программу (Финансы)" : "")];
    let text = L.join("\n"); if (text.length > 4050) text = text.slice(0, 4000) + "\n…";
    const nums = part.map((x, k) => ({ text: (x.on ? "☑" : "☐") + (a + k + 1), callback_data: "bt:" + row.id + ":" + (a + k) }));
    const kb = []; for (let i = 0; i < nums.length; i += 5) kb.push(nums.slice(i, i + 5));
    if (pages > 1) kb.push([{ text: "‹ Назад", callback_data: "bp:" + row.id + ":" + ((pg + pages - 1) % pages) }, { text: (pg + 1) + "/" + pages, callback_data: "bp:" + row.id + ":" + pg }, { text: "Далее ›", callback_data: "bp:" + row.id + ":" + ((pg + 1) % pages) }]);
    kb.push([{ text: on.length === it.length ? "☐ Снять все" : "☑ Отметить все", callback_data: "ba:" + row.id }]);
    kb.push([...(on.length ? [{ text: "✅ Внести (" + on.length + ")", callback_data: "ax:" + row.id }] : []), { text: "❌ Закрыть", callback_data: "an:" + row.id }]);
    return { text, reply_markup: { inline_keyboard: kb } };
  }
  // from — с какого дня; list — из выгрузки чата (JSON) или null — из запомненных ботом сообщений
  async function reconcile(chatId, me, from, list) {
    if (!canAsk(me.acc, "kassa")) return send(chatId, "🔒 Этот раздел вам не открыт.");
    typing(chatId);
    let src = list;
    let first = null;
    if (!src) {
      const rows = await db.select("requests", "mode=eq." + QUEUE_MODE + "&select=id,lines");
      src = rows.map((r) => r.lines || {}).filter((l) => l.date >= from);
      const all = rows.map((r) => (r.lines || {}).date).filter(Boolean).sort();
      first = all[0] || tzDate(now());
    } else src = src.filter((l) => l.date >= from);
    const cand = await unentered(src);
    const note = !list && first > from ? "\n\nℹ️ Бот помнит сообщения группы с " + dt(first) + ". Для более ранних: Telegram Desktop → группа → ⋮ → <b>Export chat history</b> → только текст, формат <b>JSON</b> → пришлите файл <code>result.json</code> в этот чат." : "";
    if (!cand.length) return send(chatId, "✅ Все расходы/приходы из группы с " + dt(from) + " уже в программе." + note);
    const items = cand.slice(0, BULK_MAX);
    const row = await actNew(chatId, me, "bulk", { from, items, more: cand.length > BULK_MAX });
    const v = bulkView(row);
    await send(chatId, v.text, { reply_markup: v.reply_markup });
    if (note) await send(chatId, note.trim());
    return { n: cand.length, on: items.filter((x) => x.on).length };
  }
  async function bulkDo(d, me) {
    const keysDone = new Set((await db.all("audit_log", "action=eq." + LOG_MODE, "entity")).map((r) => r.entity));
    let n = 0, tot = 0, skip = 0;
    for (const x of (d.items || []).filter((i) => i.on)) {
      const key = "tg:" + x.chat + ":" + x.msg;
      if (keysDone.has(key)) { skip++; continue; }
      const rate = x.cur === "uzs" ? x.rate || (await rateAt(x.date)) : 0;
      const pl = plan(x, x.dir, x.cat, rate);
      if (!(pl.usdAmt > 0)) { skip++; continue; }
      const type = x.dir === "i" ? "company_income" : "company_expense";
      const note = slashText(x.text).replace(/\s+/g, " ").trim().slice(0, 200) + " (Telegram: " + (x.from || "—") + ", " + dt(x.date) + ")";
      const op = (await db.insert("finance_ops", { type, object_id: null, category: pl.cat, size: pl.cat, ...C.payPatch(pl.pay, type, false), op_date: x.date, note, user: me.name, user_name: me.name }))[0];
      const ts = now().toISOString();
      try { await db.insert("audit_log", [{ action: x.dir === "i" ? "Telegram: приход" : "Telegram: расход", entity: "company:" + pl.cat, detail: (x.cur === "uzs" ? C.fmtDot(x.v) + " сум (" + C.fmt2(pl.usdAmt) + " $)" : C.fmt2(x.v) + " $") + " · " + note + " · сверка, внёс " + me.name, user_name: me.name, role: "telegram", ts }, { action: LOG_MODE, entity: key, detail: (op && op.id) || "", user_name: me.name, role: "telegram", ts }]); } catch (e) {}
      try { await db.del("requests", "mode=eq." + QUEUE_MODE + "&lines->>chat=eq." + encodeURIComponent(x.chat) + "&lines->>msg=eq." + x.msg); } catch (e) {}
      n++; tot += pl.usdAmt;
    }
    return { n, tot, skip };
  }
  // выгрузка истории группы из Telegram Desktop (result.json) — старые сообщения, которых бот не видел
  async function onExport(msg, me) {
    const chatId = msg.chat.id;
    if (!canAsk(me.acc, "kassa")) return send(chatId, "🔒 Этот раздел вам не открыт.");
    if (!file) return send(chatId, "⚠️ Не удалось получить файл.");
    if ((Number(msg.document.file_size) || 0) > 20e6) return send(chatId, "Файл больше 20 МБ. При экспорте выберите только текст (без фото и видео) или сократите период.");
    typing(chatId);
    let j;
    try { const f = await file(msg.document.file_id); j = JSON.parse(new TextDecoder().decode(f.bytes)); } catch (e) { return send(chatId, "⚠️ Не удалось прочитать файл. Telegram Desktop → Export chat history → формат: <b>JSON</b>."); }
    if (!j || !Array.isArray(j.messages)) return send(chatId, "⚠️ Это не экспорт Telegram (нужен result.json).");
    const cf = await cfg();
    const eid = String(j.id || "");
    const g = cf.allowed.find((x) => [eid, "-" + eid, "-100" + eid].includes(String(x.id))) || cf.allowed.find((x) => x.title && j.name && low(x.title) === low(j.name)) || (cf.allowed.length === 1 ? cf.allowed[0] : null);
    if (!g) return send(chatId, "⚠️ Этой группы нет в списке разрешённых групп в программе (Аккаунты → Telegram-бот).");
    const botId = String(memKey || "").split(":")[0];
    const txt = (t) => (Array.isArray(t) ? t.map((x) => (typeof x === "string" ? x : (x && x.text) || "")).join("") : String(t || ""));
    const list = j.messages.filter((m) => m && m.type === "message" && m.id && m.date && !(botId && m.from_id === "user" + botId))
      .map((m) => ({ chat: String(g.id), msg: m.id, date: String(m.date).slice(0, 10), from: String(m.from || ""), text: txt(m.text).trim() }))
      .filter((m) => m.text && !/^[💸💰✅❌↩️⛔🔒ℹ📊🧾⚠🗓]/u.test(m.text));
    const cap = String(msg.caption || "").trim();
    const dates = list.map((m) => m.date).sort();
    const from = cap ? parseDay(cap, tzDate(now())) : dates[0] || tzDate(now());
    try { return await reconcile(chatId, me, from, list); }
    catch (e) { console.error("tg export:", e && e.message); return send(chatId, "⚠️ Не удалось сверить: " + esc(String((e && e.message) || e)).slice(0, 200)); }
  }
  // ---------- письмо клиенту (ИИ) ----------
  async function clientMsgAI(chatId, me, oid, lang, ans) {
    if (!ai) return ans("ИИ не подключён", true);
    const st = await aiState();
    if (!st.ok) return ans("Месячный лимит ИИ исчерпан", true);
    await ans("Пишу…");
    typing(chatId);
    const facts = await clientFacts(oid);
    if (/^Obyekt topilmadi/.test(facts)) return send(chatId, "Объект не найден.");
    const m = meterNew();
    try {
      const t = await ai.text({ system: "Ты менеджер компании Thermo Engineering. Напиши клиенту сообщение для Telegram/SMS: вежливо, коротко (3–6 предложений), с точной суммой долга, мягко попроси оплатить. Используй только данные факты. Внутренние данные (себестоимость, прибыль, поставщик) не пиши. Без Markdown, только текст сообщения; в конце подпись: «С уважением, Thermo Engineering» (на узбекском — «Hurmat bilan, Thermo Engineering»).", prompt: (lang === "ru" ? "Язык: русский." : "Язык: узбекский (латиница).") + "\n\n" + facts, maxTokens: 700, meter: m.fn });
      if (t) await tg("sendMessage", { chat_id: chatId, text: cut(t.replace(/\*\*/g, ""), 4000) });
    } catch (e) { await send(chatId, "⚠️ ИИ не ответил."); }
    finally { await spend(m, me); }
  }
  // ---------- еженедельные риски и комментарий к дневному отчёту ----------
  async function riskReport() {
    const data = await loadData(["objects", "finance_ops"]);
    const day = tzDate(now()), dnum = (iso) => Date.parse(String(iso).slice(0, 10) + "T12:00:00Z"), age = (iso) => Math.round((dnum(day) - dnum(iso)) / 864e5);
    const live = data.objects.filter((o) => C.isLive(o) && o.status !== "closed");
    const below = [];
    live.forEach((o) => (Array.isArray(o.items) ? o.items : []).forEach((i) => { const p = Number(i && i.price) || 0, c = Number(i && i.cost) || 0, q = Number(i && i.qty) || 0; if (p > 0 && c > 0 && q > 0 && p < c - 0.004) below.push({ o, i, loss: (c - p) * q }); }));
    below.sort((a, b) => b.loss - a.loss);
    const late = live.map((o) => { const old = pendingItems(o).filter((i) => i.batch_date && age(i.batch_date) >= 7); return { o, n: old.length, d: old.length ? Math.max(...old.map((i) => age(i.batch_date))) : 0 }; }).filter((r) => r.n).sort((a, b) => b.d - a.d);
    const lowM = live.map((o) => ({ o, f: C.calcObject(o, data.finance_ops) })).filter((r) => r.f.saleNet > 0.004 && r.f.margin < 10).sort((a, b) => a.f.margin - b.f.margin);
    const stale = data.objects.filter((o) => C.isLive(o)).map((o) => {
      const f = C.calcObject(o, data.finance_ops);
      const last = [String(o.created_at || "").slice(0, 10), ...data.finance_ops.filter((x) => x.object_id === o.id && x.type === "client_payment" && !x.voided).map(opDay)].filter(Boolean).sort().pop() || day;
      return { o, debt: f.clientDebt, d: age(last) };
    }).filter((r) => r.debt > 0.004 && r.d >= 30).sort((a, b) => b.debt - a.debt);
    if (!below.length && !late.length && !lowM.length && !stale.length) return null;
    const L = ["⚠️ <b>Недельный контроль · " + dt(day) + "</b>"];
    if (below.length) L.push("", "📉 <b>Продано ниже себестоимости</b> (" + below.length + " поз., убыток " + usd(below.reduce((a, r) => a + r.loss, 0)) + "):", ...below.slice(0, 10).map((r) => "• " + esc(r.o.name || "") + ": " + esc(cut(r.i.name, 50)) + " — продажа " + usd(r.i.price) + " < себестоимость " + usd(r.i.cost)));
    if (late.length) L.push("", "🚚 <b>Не доставлено больше 7 дней</b>:", ...late.slice(0, 10).map((r) => "• " + esc(r.o.name || "") + " — " + r.n + " поз., " + r.d + " дн."));
    if (lowM.length) L.push("", "💸 <b>Низкая маржа (меньше 10%)</b>:", ...lowM.slice(0, 10).map((r) => "• " + esc(r.o.name || "") + " — маржа " + C.round2(r.f.margin) + "%, прибыль " + usd(r.f.gross)));
    if (stale.length) L.push("", "⏳ <b>Есть долг, оплат нет 30+ дней</b> (" + usd(stale.reduce((a, r) => a + r.debt, 0)) + "):", ...stale.slice(0, 10).map((r) => "• " + esc(r.o.name || "") + (r.o.client ? " (" + esc(r.o.client) + ")" : "") + " — " + usd(r.debt) + " · " + r.d + " дн."));
    return L.join("\n");
  }
  async function dailyComment(day) {
    try {
      if (!ai) return "";
      const st = await aiState(); if (!st.ok) return "";
      const data = await loadData(["finance_ops"]);
      const ops = data.finance_ops.filter((x) => !x.voided);
      const IN = ["client_payment", "company_income"], OUT = ["company_expense", "supplier_payment", "expense", "bonus_payment"];
      const per = (d, types) => ops.filter((x) => opDay(x) === d && types.includes(x.type)).reduce((a, x) => a + (Number(x.amount) || 0), 0);
      let si = 0, so = 0, n = 0;
      for (let k = 1; k <= 30; k++) { const d = addDays(day, -k); if (dowOf(d) === 0) continue; si += per(d, IN); so += per(d, OUT); n++; }
      const big = ops.filter((x) => opDay(x) === day && [...IN, ...OUT].includes(x.type) && x.category !== C.SALARY_CAT).sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0)).slice(0, 3).map((x) => C.opName(x) + " " + C.round2(x.amount) + " $" + (x.category ? " (" + x.category + ")" : ""));
      const m = meterNew();
      const t = await ai.text({ system: "Ты пишешь комментарий к ежедневному отчёту для руководителя компании. На русском, 1–2 коротких предложения, простой текст без Markdown. Используй только данные цифры, не додумывай. Если заметная разница с обычным (±30%) или крупная операция — скажи об этом; если всё как обычно — коротко так и скажи.",
        prompt: "Сегодня " + dt(day) + ": приход " + C.round2(per(day, IN)) + " $, расход " + C.round2(per(day, OUT)) + " $.\nЗа последние 30 дней (без воскресений) в среднем в день: приход " + C.round2(si / Math.max(1, n)) + " $, расход " + C.round2(so / Math.max(1, n)) + " $.\nКрупнейшие операции сегодня: " + (big.join("; ") || "нет"), maxTokens: 400, meter: m.fn });
      await spend(m, null);
      return String(t || "").replace(/\*\*/g, "").trim().slice(0, 500);
    } catch (e) { console.error("tg daily ai:", e && e.message); return ""; }
  }
  // ---------- заметки из личного чата ----------
  const noteKb = (id, shared) => ({ inline_keyboard: [[{ text: shared ? "🔒 Только мне" : "👥 Видно всем", callback_data: "ns:" + id }, { text: "🗑 Удалить", callback_data: "nd:" + id }]] });
  async function saveNote(msg, me) {
    const { title, text } = noteSplit(msg.text);
    if (!title && !text) return;
    const lines = { title, text, color: "", pinned: false, shared: false, user_id: me.user.id, author: me.name, updated_at: now().toISOString(), via: "tg" };
    let row;
    try { row = (await db.insert("requests", { mode: "te_note", source: "note", lines }))[0]; }
    catch (e) { return send(msg.chat.id, "⚠️ Заметка не сохранена: " + esc(e.message).slice(0, 200), { reply_to_message_id: msg.message_id }); }
    return send(msg.chat.id, "📝 <b>Saqlandi</b> — dasturdagi «Заметки»da · 🔒 faqat sizga", { reply_to_message_id: msg.message_id, reply_markup: row && row.id ? noteKb(row.id, false) : undefined });
  }
  async function privCallback(cq, ans, edit) {
    const me = await whoAmI(cq.from && cq.from.id);
    if (!me) return ans("Аккаунт не подключён", true);
    const data0 = String(cq.data || ""), i = data0.indexOf(":");
    const act = i < 0 ? data0 : data0.slice(0, i), id = i < 0 ? "" : data0.slice(i + 1);
    if (act === "ns" || act === "nd") {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return ans();
      const row = (await db.select("requests", "id=eq." + id + "&mode=eq.te_note&select=id,lines"))[0];
      if (!row || !row.lines || row.lines.user_id !== me.user.id) { await edit("📝 Заметка не найдена (удалена)."); return ans(); }
      try {
        if (act === "nd") { await db.del("requests", "id=eq." + id); await edit("🗑 Заметка удалена."); return ans("Удалено"); }
        const shared = !row.lines.shared;
        await db.update("requests", "id=eq." + id, { lines: { ...row.lines, shared, updated_at: now().toISOString() } });
        await edit("📝 <b>Сохранено</b> — в «Заметках» программы · " + (shared ? "👥 видно всем" : "🔒 только вам"), noteKb(id, shared));
        return ans(shared ? "Видно всем" : "Только вам");
      } catch (e) { return ans("Ошибка: " + String(e.message || e).slice(0, 150), true); }
    }
    const chatId = cq.message.chat.id;
    const [id1, n2] = id.split(":");
    if (act === "rx") return ruleDel(cq, me, id, ans, edit);
    if (["ax", "an", "ao", "aq", "as", "aw", "ad", "bt", "ba", "bp", "ac"].includes(act)) return actCallback(cq, me, act, id1, n2, ans, edit);
    if (act === "undo") return undo(cq, id, me.name, ans, edit);
    if (act === "rd") {
      const row = (await db.select("requests", "id=eq." + id + "&mode=eq." + REMIND_MODE + "&select=id,lines"))[0];
      if (row && String(row.lines.tg) === String(chatId)) await db.del("requests", "id=eq." + id);
      await edit("❌ Напоминание отменено."); return ans();
    }
    if (act === "kc") {
      if (!canAsk(me.acc, "kassa") || !/^\d{4}-\d{2}-\d{2}$/.test(id)) return ans("Этот раздел вам не открыт", true);
      const upd = await closeKassa(id, me);
      try { await tg("editMessageReplyMarkup", { chat_id: chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }); } catch (e) {}
      await send(chatId, "🧾 Касса " + dt(id) + (upd ? " обновлена" : " закрыта") + " — сохранено в «Заметках» программы.");
      return ans("Сохранено");
    }
    if (["dl", "dv", "ds"].includes(act)) {
      if (!canAsk(me.acc, "dostavka")) return ans("Этот раздел вам не открыт", true);
      const data = await loadData(["objects", "masters", "suppliers"]);
      if (act === "dl") { const v = delivList(data); await edit(v.text, v.reply_markup); return ans(); }
      const o = data.objects.find((x) => x.id === id1);
      if (!o) { await edit("Объект не найден.", { inline_keyboard: [[{ text: "⬅️ Список", callback_data: "dl" }]] }); return ans(); }
      if (act === "dv") { const v = delivCard(o, data); await edit(v.text, v.reply_markup); return ans(); }
      const n = await delivDo(o, Number(n2) || 0, me);
      const d2 = await loadData(["objects", "masters", "suppliers"]); const o2 = d2.objects.find((x) => x.id === id1) || o;
      const v = delivCard(o2, d2); await edit(v.text, v.reply_markup);
      return ans(n ? "Доставлено: " + n + " поз." : "Всё уже отмечено");
    }
    if (["pa", "pk", "pm", "px", "ox", "mx", "mxa"].includes(act)) {
      if (!canAsk(me.acc, "obyekt") || !money$(me.acc)) return ans("Этот раздел вам не открыт", true);
      if (act === "px") { await edit("❌ Не внесено."); return ans(); }
      const data = await loadData(act === "pa" || act === "pk" || act === "pm" ? ["objects"] : ["objects", "finance_ops"]);
      const o = data.objects.find((x) => x.id === id1);
      if (!o) return ans("Объект не найден", true);
      if (act === "pa") { await send(chatId, "💳 Добавить оплату · <a href=\"" + OBJ_URL + o.id + "\">" + esc(o.name || "—") + "</a>\nНапишите сумму: <code>500$</code>, <code>1 200 000 сум</code>, <code>300$ карта</code>", { reply_markup: { force_reply: true, input_field_placeholder: "например: 500$" } }); return ans(); }
      if (act === "pm") { const orig = cq.message.reply_to_message; const v = orig && (await payView(o, orig.text || "", Number(n2) || 0)); if (v) await edit(v.text, v.reply_markup); return ans(); }
      if (act === "pk") return payDo(cq, me, o.id, Number(n2) || 0, ans, edit);
      if (act === "mx") { const t = await clientMsg(o, data); if (!t) return ans("Долга нет", true); await send(chatId, t, ai ? { reply_markup: { inline_keyboard: [[{ text: "✨ ИИ: на узбекском", callback_data: "mxa:" + o.id + ":uz" }, { text: "✨ ИИ: на русском", callback_data: "mxa:" + o.id + ":ru" }]] } } : {}); return ans("Текст готов — скопируйте или перешлите"); }
      if (act === "mxa") return clientMsgAI(chatId, me, o.id, n2 === "ru" ? "ru" : "uz", ans);
      if (act === "ox") {
        if (!upload) return ans("Не удалось отправить файл", true);
        const prods = await db.all("products", "", "id,code,name");
        const bytes = await C.clientSheetBytes(o, data.finance_ops.filter((x) => x.object_id === o.id), prods);
        await upload("sendDocument", { chat_id: chatId, caption: "📄 " + (o.name || "") + " — для клиента" }, { name: "Объект_" + String(o.name || "obj").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60) + ".xlsx", bytes, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
        return ans("Excel отправлен");
      }
    }
    if (!["ol", "oq", "o", "op", "om"].includes(act)) return ans();
    if (!canAsk(me.acc, "obyekt")) return ans("Этот раздел вам не открыт", true);
    if (act === "oq") { await ask(cq.message.chat.id, PROMPTS[0]); return ans(); }
    const data = await loadData(act === "ol" ? ["objects"] : ["objects", "finance_ops", "masters"]);
    if (act === "ol") { const v = objList(data, ""); await edit(v.text, v.reply_markup); return ans(); }
    const o = data.objects.find((x) => x.id === id);
    if (!o) { await edit("Объект не найден (возможно, удалён).", { inline_keyboard: [[{ text: "🏠 Список", callback_data: "ol" }]] }); return ans(); }
    const v = act === "o" ? objCard(o, data, me.acc) : act === "op" ? (money$(me.acc) ? objPays(o, data) : objCard(o, data, me.acc)) : objMats(o, me.acc);
    await edit(v.text, v.reply_markup);
    return ans();
  }
  // ---------- отчёты по расписанию (GitHub Actions будит функцию каждые 10 минут) ----------
  async function debtReport(days) {
    const data = await loadData(["objects", "finance_ops", "suppliers", "wh_moves"]);
    const day = tzDate(now()), dnum = (iso) => Date.parse(String(iso).slice(0, 10) + "T12:00:00Z");
    const cl = data.objects.filter((o) => C.isLive(o)).map((o) => {
      const f = C.calcObject(o, data.finance_ops);
      const last = [String(o.created_at || "").slice(0, 10), ...data.finance_ops.filter((x) => x.object_id === o.id && x.type === "client_payment").map((x) => String(x.op_date || x.created_at || "").slice(0, 10))].filter(Boolean).sort().pop() || day;
      return { o, debt: f.clientDebt, age: Math.round((dnum(day) - dnum(last)) / 864e5) };
    }).filter((r) => r.debt > 0.004 && r.age >= days).sort((a, b) => b.debt - a.debt);
    const sp = data.suppliers.map((s) => ({ s, st: C.supplierStats(s, data.objects, data.finance_ops, data.wh_moves) })).filter((r) => r.st.debt > 0.004).sort((a, b) => b.st.balance - a.st.balance);
    const t1 = cl.reduce((a, r) => a + r.debt, 0), t2 = sp.reduce((a, r) => a + r.st.debt, 0);
    return ["🗓 <b>Итоги месяца · долги · " + dt(day) + "</b>", "",
      "💳 <b>Клиенты</b> (старше " + days + " дн.): <b>" + usd(t1) + "</b>", ...(cl.length ? cl.slice(0, 25).map((r, i) => (i + 1) + ". " + esc(r.o.name) + (r.o.client ? " (" + esc(r.o.client) + ")" : "") + " — <b>" + usd(r.debt) + "</b> · " + r.age + " дн.") : ["✅ нет"]),
      "", "🚚 <b>Поставщики</b>: <b>" + usd(t2) + "</b>", ...(sp.length ? sp.slice(0, 25).map((r, i) => (i + 1) + ". " + esc(r.s.name) + " — <b>" + usd(r.st.balance) + "</b>") : ["✅ нет"])].join("\n");
  }
  async function markOnce(key) {
    const done = await db.select("audit_log", "action=eq." + LOG_MODE + "&entity=eq." + encodeURIComponent(key) + "&select=id&limit=1");
    if (done.length) return false;
    await db.insert("audit_log", { action: LOG_MODE, entity: key, detail: "", user_name: "Telegram-бот", role: "telegram", ts: now().toISOString() });
    return true;
  }
  async function reminders(sent) {
    const rows = await db.select("requests", "mode=eq." + REMIND_MODE + "&select=id,lines");
    for (const r of rows) {
      if (!r.lines || !(Date.parse(r.lines.at) <= now().getTime())) continue;
      let gone = [];
      try { gone = await db.del("requests", "id=eq." + r.id); } catch (e) { continue; }
      if (!gone || !gone.length) continue; // уже отправил другой запуск
      try { await send(r.lines.tg, "⏰ <b>Напоминание</b>\n" + esc(r.lines.text || "")); sent.push(r.lines.tg); } catch (e) {}
    }
  }
  async function tick() {
    const sent = [];
    try { await reminders(sent); } catch (e) { console.error("tg reminders:", e && e.message); }
    if (unified) { try { await attTick(); } catch (e) { console.error("att tick:", e && e.message); } }
    if (unified) { try { await zkFixQueue(); } catch (e) { console.error("zk fix:", e && e.message); } }
    if (unified) { try { await zkAutoPost(); } catch (e) { console.error("zk auto:", e && e.message); } try { await zkCheckDay(); } catch (e) { console.error("zk check:", e && e.message); } if (Number(tzTime(now()).slice(3, 5)) < 6) { try { await zkPinUpdate(); } catch (e) { console.error("zk pin:", e && e.message); } } try { await ordQueue(); } catch (e) { console.error("ordq:", e && e.message); } }
    const cf = await cfg();
    const rp = repCfg(cf.c && cf.c.lines);
    const day = tzDate(now()), hm = tzTime(now());
    const wantDaily = rp.daily.on && isDue(hm, rp.daily.time), wantDebts = rp.debts.on && isLastDay(day) && isDue(hm, rp.debts.time);
    const wantRisk = rp.risk.on && dowOf(day) === rp.risk.dow && isDue(hm, rp.risk.time);
    if (hm.slice(3) < "10") await actCleanup(); // раз в час: старые неподтверждённые действия
    if (hm === "03:00" || hm === "03:05") { try { await db.del("requests", "mode=eq." + QUEUE_MODE + "&created_at=lt." + new Date(now().getTime() - 120 * 864e5).toISOString()); } catch (e) {} }
    if (!wantDaily && !wantDebts && !wantRisk) return sent;
    const P = await people();
    const to = (need) => P.all().filter((m) => (rp.to ? rp.to.includes(String(m.user.id)) : isFull(m.acc)) && canAsk(m.acc, need));
    const blast = async (list, text, extra = {}) => { for (const m of list) { try { await send(m.tg, text.length > 4000 ? text.slice(0, 3990) + "\n…" : text, extra); sent.push(m.tg); } catch (e) { /* человек остановил бота */ } } };
    if (wantDaily && (await markOnce("rep:daily:" + day))) {
      const list = to("kassa");
      if (list.length) {
        const note = rp.daily.ai ? await dailyComment(day) : "";
        await blast(list, "📊 <b>Ежедневный отчёт</b>\n\n" + (await kassa(day)) + "\n\n" + (await today(day)) + (note ? "\n\n🤖 " + esc(note) : ""), { reply_markup: kcKb(day) });
      }
    }
    if (wantRisk && (await markOnce("rep:risk:" + day))) {
      const list = to("obyekt").filter((m) => fin$(m.acc));
      const t = list.length ? await riskReport() : null;
      if (t) await blast(list, t);
    }
    if (wantDebts && (await markOnce("rep:debts:" + day.slice(0, 7)))) {
      const list = to("qarz");
      if (list.length) await blast(list, await debtReport(rp.debts.days));
    }
    return sent;
  }

  // меню команд выставляется само один раз (после выкладки новой версии); имя бота — для ссылок «Ulash» в программе
  let menuDone = false;
  async function saveBotName() {
    const me = await botMe(); if (!me) return;
    const cf = await cfg();
    if (cf.p && cf.p.lines && cf.p.lines.bot === me) return;
    if (cf.p) await db.update("requests", "id=eq." + cf.p.id, { lines: { ...(cf.p.lines || {}), bot: me } });
    else await db.insert("requests", { mode: PEND_MODE, source: "config", lines: { groups: [], bot: me } });
  }
  return {
    attWeb,
    async handle(upd) {
      if (upd && upd.te_cron) return smeta ? undefined : zakaz ? zkTick() : tick();
      if (!smeta && upd && (upd.message || upd.edited_message)) { try { await grpLog(upd.message || upd.edited_message, !upd.message); } catch (e) { console.error("grp log:", e && e.message); } }
      if (upd && upd.edited_message && !upd.message) return;
      if (upd && upd.te_recaption) return ZKON ? zkRecaption() : undefined;
      if (upd && upd.te_rezk) return ZKON ? zkReguess() : undefined;
      if (upd && upd.te_ordq) return ZKON ? ordQueue() : undefined;
      if (unified) {
        if (!menuDone) { menuDone = true; try { await setupMenu(tg); await saveBotName(); await zkSaveName(); } catch (e) { menuDone = false; } }
        if (upd.callback_query) {
          const cq = upd.callback_query, d = String(cq.data || ""), m = cq.message || {}, chat = m.chat || {};
          const ans = (text, alert) => tg("answerCallbackQuery", { callback_query_id: cq.id, text: text || "", show_alert: !!alert }).catch(() => {});
          if (/^z[a-z]:/.test(d)) return zkCallback(cq, ans);
          if (/^w[a-z]:/.test(d)) return ordCallback(cq, ans, (text, reply_markup) => tg("editMessageText", { chat_id: chat.id, message_id: m.message_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(reply_markup ? { reply_markup } : {}) }));
          return onCallback(cq);
        }
        if (upd.message) { if (ZKON) { try { await zkFwdWatch(upd.message); } catch (e) { console.error("zk fwd:", e && e.message); } } return onMessage(upd.message); }
        if (upd.my_chat_member) {
          const ch = upd.my_chat_member.chat || {}, st = upd.my_chat_member.new_chat_member && upd.my_chat_member.new_chat_member.status;
          if (ch.type === "group" || ch.type === "supergroup") {
            if (st === "member" || st === "administrator") { const z = await zkCfg(); await zkPending(z, ch); const cf = await cfg(); if (!isAllowed(cf, ch.id) && !z.sup[String(ch.id)]) await addPending(cf, ch); }
            else if (st === "left" || st === "kicked") await zkGone(await zkCfg(), ch);
          }
        }
        return;
      }
      if (zakaz) {
        if (!menuDone) { menuDone = true; try { for (const scope of [{ type: "default" }, { type: "all_group_chats" }, { type: "all_private_chats" }]) await tg("deleteMyCommands", { scope }); await zkSaveName(); } catch (e) { menuDone = false; } }
        if (upd.callback_query) return /^z[a-z]:/.test(String(upd.callback_query.data || "")) ? zkCallback(upd.callback_query, (text, alert) => tg("answerCallbackQuery", { callback_query_id: upd.callback_query.id, text: text || "", show_alert: !!alert }).catch(() => {})) : undefined;
        if (upd.message) return onZakazMessage(upd.message);
        if (upd.my_chat_member) { const ch = upd.my_chat_member.chat || {}, st = upd.my_chat_member.new_chat_member && upd.my_chat_member.new_chat_member.status; if (ch.type === "group" || ch.type === "supergroup") { if (st === "member" || st === "administrator") await zkPending(await zkCfg(), ch); else if (st === "left" || st === "kicked") await zkGone(await zkCfg(), ch); } }
        return;
      }
      if (!menuDone) { menuDone = true; try { if (smeta) { for (const scope of [{ type: "default" }, { type: "all_group_chats" }]) await tg("deleteMyCommands", { scope }); await tg("setMyCommands", { commands: [{ command: "start", description: "Как пользоваться" }, { command: "qoidalar", description: "Какой товар у какого поставщика" }], scope: { type: "all_private_chats" } }); } else { await setupMenu(tg); await saveBotName(); } } catch (e) { menuDone = false; } }
      if (smeta && upd.my_chat_member) return;
      if (upd.callback_query) return onCallback(upd.callback_query);
      if (upd.message) return onMessage(upd.message);
      if (upd.my_chat_member) {
        const ch = upd.my_chat_member.chat || {}, st = upd.my_chat_member.new_chat_member && upd.my_chat_member.new_chat_member.status;
        if ((ch.type === "group" || ch.type === "supergroup") && (st === "member" || st === "administrator")) {
          const cf = await cfg();
          if (!isAllowed(cf, ch.id)) { await addPending(cf, ch); return send(ch.id, NOT_ALLOWED); }
          if (st === "member") return send(ch.id, "ℹ️ Чтобы я читал все сообщения группы, сделайте меня <b>админом</b> (Группа → Администраторы → добавить).");
        }
      }
    },
  };
}
