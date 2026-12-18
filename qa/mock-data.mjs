// Демо-данные для автотеста и скриншотов (выдуманные, не из рабочей базы).
import { createHash, randomUUID } from "node:crypto";
const uuid = () => randomUUID();
export const BOSS_ID = "11111111-1111-4111-8111-111111111111";
const hp = (pw) => createHash("sha256").update("thermo:" + pw).digest("hex");
const day = (n) => { const d = new Date(Date.now() - n * 864e5); return d.toISOString().slice(0, 10); };
const ts = (n) => new Date(Date.now() - n * 864e5).toISOString();
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];

export function makeData() {
  const suppliers = ["Isitish Market", "Termo Lider", "Aqua Trade", "Kotyol Servis", "Gaz Texnika", "Truba Plast"].map((name, i) => ({
    id: uuid(), name, contact: "Менеджер", phone: "+998 90 000 00 0" + i, currency: "$", segment: "комфорт", status: "active", created_at: ts(200 - i) }));
  const catalog = [
    ["Котёл газовый настенный 24 кВт", "Котлы", "шт", 520, 690], ["Котёл газовый настенный 32 кВт", "Котлы", "шт", 640, 840],
    ["Электрокотёл 12 кВт", "Котлы", "шт", 310, 420], ["Тепловой насос воздух-вода 9 кВт", "Тепловые насосы", "шт", 2900, 3650],
    ["Тепловой насос воздух-вода 16 кВт", "Тепловые насосы", "шт", 4300, 5400], ["Бойлер косвенного нагрева 200 л", "Бойлеры", "шт", 610, 780],
    ["Радиатор алюминиевый 500/80 (секция)", "Радиаторы", "секц", 6.2, 8.5], ["Радиатор стальной 22 500×1000", "Радиаторы", "шт", 58, 79],
    ["Труба PPR 20×3,4", "Трубы", "м", 0.6, 0.95], ["Труба PPR 25×4,2", "Трубы", "м", 0.9, 1.4], ["Труба PEX 16×2,0", "Трубы", "м", 0.7, 1.1],
    ["Тёплый пол коллектор 8 выходов", "Тёплый пол", "шт", 115, 160], ["Насос циркуляционный 25-60", "Насосы", "шт", 62, 89],
    ["Группа безопасности котла", "Арматура", "шт", 18, 27], ["Кран шаровой 1/2\"", "Арматура", "шт", 3.1, 4.8], ["Кран шаровой 3/4\"", "Арматура", "шт", 4.4, 6.6],
    ["Расширительный бак 24 л", "Арматура", "шт", 21, 31], ["Терморегулятор комнатный", "Автоматика", "шт", 24, 37], ["Коллекторная группа 3 контура", "Тёплый пол", "шт", 230, 320],
    ["Дымоход коаксиальный 1 м", "Дымоходы", "шт", 29, 42], ["Фильтр магнитный", "Арматура", "шт", 34, 49], ["Утеплитель трубы 22 мм", "Монтаж", "м", 0.3, 0.55],
  ];
  const products = catalog.map(([name, category, unit, cost, price], i) => ({ id: uuid(), code: String(i + 1), name, category, brand: "", supplier_id: suppliers[i % suppliers.length].id,
    segment: "комфорт", size: "", unit, cost, price, stock: 0, min_stock: 0, status: "active", created_at: ts(150), price_updated: ts(10) }));
  const masters = ["Азиз Каримов", "Бахтиёр Юсупов", "Шерзод Рахимов", "Дилшод Тошев"].map((name, i) => ({ id: uuid(), name, phone: "+998 93 111 22 3" + i, specialty: pick(["Отопление", "Сантехника", "Котельная"]), bonus_percent: 10, status: "active", created_at: ts(180) }));
  const clients = ["Дом на Юнусабаде", "Коттедж в Кибрае", "Офис «Navoiy Plaza»", "Квартира Чиланзар-9", "Ресторан «Bahor»", "Дом в Ташкентской обл.", "Склад «Agro Invest»", "Школа №12 (котельная)", "Таунхаус Мирабад", "Клиника «Shifo»"];
  const statuses = ["paid", "payment", "payment", "paid", "approved", "payment", "draft", "paid", "payment", "draft"];
  const objects = [], finance_ops = [];
  clients.forEach((name, i) => {
    const items = []; const n = 4 + Math.floor(rnd() * 6);
    for (let k = 0; k < n; k++) { const p = products[(i * 3 + k * 5) % products.length]; const q = p.unit === "м" ? 40 + Math.floor(rnd() * 120) : p.unit === "секц" ? 30 + Math.floor(rnd() * 60) : 1 + Math.floor(rnd() * 4);
      items.push({ id: uuid(), product_id: p.id, name: p.name, size: "", unit: p.unit, qty: q, cost: p.cost, price: p.price, supplier_id: p.supplier_id, manual: false, shipped: true }); }
    const sale = items.reduce((a, x) => a + x.qty * x.price, 0);
    const m = masters[i % masters.length];
    const o = { id: uuid(), name, client: pick(["Алишер", "Нодира", "Рустам", "Камола", "Жасур"]), phone: "+998 97 555 4" + (10 + i), master: m.name, master_id: m.id, manager: "Менеджер",
      address: "г. Ташкент", segment: "комфорт", status: statuses[i], items, created_at: ts(60 - i * 5), updated_at: ts(30 - i * 2) };
    if (o.status === "payment") items.slice(-2).forEach((x) => { x.shipped = false; }); // часть товара ещё не отгружена
    objects.push(o);
    if (["payment", "paid"].includes(o.status)) {
      const paid = o.status === "paid" ? sale : Math.round(sale * (0.4 + rnd() * 0.4));
      finance_ops.push({ id: uuid(), object_id: o.id, type: "client_payment", amount: Math.round(paid * 100) / 100, reason: "Наличные $", op_date: day(40 - i * 3), voided: false, user_name: "Руководитель", created_at: ts(40 - i * 3) });
      finance_ops.push({ id: uuid(), object_id: o.id, master_id: m.id, type: "bonus", amount: Math.round(sale * 0.05), op_date: day(35 - i * 3), voided: false, user_name: "Руководитель", created_at: ts(35 - i * 3) });
    }
  });
  // закрытые объекты — для раздела «Архив»
  [["Дом в Зангиате", 95], ["Котельная «Mega Planet»", 80], ["Квартира Юнусабад-4", 70]].forEach(([name, ago], j) => {
    const items = [0, 4, 9, 13].map((k) => { const p = products[(k + j * 2) % products.length]; return { id: uuid(), product_id: p.id, name: p.name, size: "", unit: p.unit, qty: p.unit === "м" ? 60 : 2, cost: p.cost, price: p.price, supplier_id: p.supplier_id, manual: false, shipped: true }; });
    const sale = items.reduce((a, x) => a + x.qty * x.price, 0); const m = masters[j % masters.length];
    const o = { id: uuid(), name, client: pick(["Алишер", "Нодира", "Рустам"]), phone: "+998 97 555 5" + (20 + j), master: m.name, master_id: m.id, manager: "Менеджер", address: "г. Ташкент", segment: "комфорт", status: "closed", items, created_at: ts(ago), updated_at: ts(ago - 20) };
    objects.push(o);
    finance_ops.push({ id: uuid(), object_id: o.id, type: "client_payment", amount: Math.round(sale * 100) / 100, reason: "Наличные $", op_date: day(ago - 15), voided: false, user_name: "Руководитель", created_at: ts(ago - 15) });
  });
  suppliers.forEach((s, i) => finance_ops.push({ id: uuid(), supplier_id: s.id, type: "supplier_payment", amount: 800 + i * 450, reason: "Наличные $", op_date: day(20 - i), voided: false, user_name: "Руководитель", created_at: ts(20 - i) }));
  [["Аренда офиса", 900], ["Транспорт", 240], ["Связь и интернет", 60]].forEach(([n, a], i) => finance_ops.push({ id: uuid(), type: "company_expense", amount: a, note: n, size: "", category: "", op_date: day(10 + i), voided: false, user_name: "Руководитель", created_at: ts(10 + i) }));
  const warehouse = products.slice(0, 12).map((p, i) => ({ id: uuid(), product_id: p.id, name: p.name, size: "", unit: p.unit, qty: p.unit === "м" ? 150 + i * 10 : 3 + (i % 5), cost: p.cost, price: p.price, supplier_id: p.supplier_id, created_at: ts(50) }));
  const wh_moves = warehouse.map((w, i) => ({ id: uuid(), product_id: w.product_id, name: w.name, qty: w.qty, dir: "in", op_date: day(50 - i), note: "Закупка", user_name: "Руководитель", created_at: ts(50 - i) }));
  const users = [{ id: BOSS_ID, username: "demo", name: "Руководитель (демо)", role: "boss", status: "active", pass_hash: hp("demo"), created_at: ts(300) },
    { id: uuid(), username: "manager", name: "Менеджер", role: "manager", status: "active", pass_hash: hp("x"), created_at: ts(290) }];
  const audit_log = finance_ops.slice(0, 15).map((o, i) => ({ id: uuid(), ts: ts(i), user_name: "Руководитель", action: "Операция: " + o.type, target: "finance_ops", details: "", created_at: ts(i) }));
  const usta_lists = [{ id: uuid(), master_name: "Азиз Каримов", phone: "+998 93 111 22 30", lines: [{ name: "Труба PPR 20", qty: 50, unit: "м" }, { name: "Кран шаровой 1/2", qty: 8, unit: "шт" }], status: "new", created_at: ts(1) }];
  return { suppliers, products, masters, objects, finance_ops, requests: [], warehouse, wh_moves, users, audit_log, usta_lists };
}
