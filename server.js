const express = require("express"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const app = express();
app.set("trust proxy", 1); // خلف بروكسي الاستضافة (Render/Railway) عشان الـ IP الحقيقي
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const FILE = process.env.DATA_FILE || path.join(__dirname, "data.json");
const ADMIN = process.env.ADMIN_PIN || "9999";   // CHANGE on your host
const DRIVER = process.env.DRIVER_PIN || "1234"; // CHANGE on your host

const TYPES = ["burger","pizza","crepe","shawarma","chicken","fries","drink","salad","pasta","dessert","egg","pie","kofta","x"];
// NOTE: dishes and prices below are SAMPLE data. Replace them with each restaurant's real menu from the admin page.
const DEF = { v: 2, cfg: { base: 15, perKm: 4, min: 20, free: 500, share: 80, minPerKm: 3 }, nid: 1, orders: [],
  drivers: ["أحمد", "محمود"],
  rests: [
    { id: 1, n: "مطعم الحمزاوي", e: "🌯", d: 0.5, prep: 15, items: [["كريب فراخ", 60, "crepe"], ["بيتزا مارجريتا", 90, "pizza"], ["حواوشي", 45, "shawarma"], ["مكرونة بشاميل", 55, "pasta"], ["شاي", 10, "drink"]] },
    { id: 2, n: "مطعم زاد بريك", e: "🍕", d: 0.5, prep: 20, items: [["بيتزا مارجريتا", 100, "pizza"], ["بيتزا بيبروني", 130, "pizza"], ["سندوتش برجر", 85, "burger"], ["بطاطس", 30, "fries"], ["بيبسي", 15, "drink"]] },
    { id: 3, n: "مطعم فرست بروست", e: "🍗", d: 0.6, prep: 15, items: [["وجبة بروست", 110, "chicken"], ["سندوتش زنجر", 70, "burger"], ["بطاطس", 25, "fries"], ["كولسلو", 15, "salad"]] },
    { id: 4, n: "فول السندلاوي", e: "🍳", d: 5.8, prep: 10, items: [["فطار شعبي", 35, "egg"], ["فول بالزيت", 12, "egg"], ["طعمية", 10, "x"], ["شاي", 10, "drink"]] },
    { id: 5, n: "مطعم أبو محمود", e: "🥞", d: 5.0, prep: 15, items: [["فطير مشلتت بالعسل", 40, "pie"], ["فطير بالجبنة", 50, "pie"], ["فطير بالسجق", 60, "pie"]] },
    { id: 6, n: "مطعم طاهر للكفتة", e: "🍢", d: 6.1, prep: 15, items: [["ساندوتش كفتة", 55, "kofta"], ["وجبة كفتة", 120, "kofta"], ["سلطة", 15, "salad"], ["بطاطس", 25, "fries"]] }] };
const GEO = { 1: [25.9165, 32.7612], 2: [25.9178, 32.7601], 4: [25.8995, 32.7520], 5: [25.8840, 32.7485] };
DEF.rests.forEach((r) => { const g = GEO[r.id]; if (g) { r.lat = g[0]; r.lng = g[1]; } });
let D; try { D = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) { D = null; }
if (!D) D = DEF;
else if (D.v !== 2) D = { ...DEF, orders: D.orders || [], nid: D.nid || 1 }; // upgrade old demo data, keep orders
const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(D)); } catch (e) { console.error("save failed", e.message); } };

const role = (req) => { const p = req.get("x-pin"); return p === ADMIN ? "admin" : p === DRIVER ? "driver" : null; };
const need = (r) => (req, res, next) => {
  const x = role(req);
  if (!x || (r === "admin" && x !== "admin")) return res.status(401).json({ error: "الرقم السري غلط" });
  req.role = x; next();
};
const str = (s, n) => String(s == null ? "" : s).trim().slice(0, n);
const num = (v, d) => (Number.isFinite(+v) ? +v : d);

function quote(r, sub) {
  const c = D.cfg, raw = Math.max(c.min, Math.round(c.base + r.d * c.perKm));
  const fee = c.free && sub >= c.free ? 0 : raw, eta = r.prep + Math.round(r.d * c.minPerKm);
  return { fee, eta, etaMax: eta + 10, total: sub + fee, courier: Math.round(raw * c.share / 100) };
}
const coord = (lat, lng) => { const a = lat == null || lat === "" ? NaN : +lat, b = lng == null || lng === "" ? NaN : +lng;
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: +a.toFixed(6), lng: +b.toFixed(6) } : undefined; };
const pub = (o) => ({ id: o.id, code: o.code, rest: o.rest, status: o.status, driver: o.driver, eta: o.eta, etaMax: o.etaMax, total: o.total, fee: o.fee, sub: o.sub,
  time: o.time, photo: o.photo, restLoc: o.restLoc, custLoc: o.custLoc, loc: o.loc });

// حماية بسيطة من السبام: 8 طلبات كل 10 دقايق للـ IP
const hits = new Map();
const limit = (req, res, next) => {
  const now = Date.now(), k = req.ip, a = (hits.get(k) || []).filter((t) => now - t < 600000);
  if (a.length >= 8) return res.status(429).json({ error: "طلبات كتير، جرب بعد شوية" });
  a.push(now); hits.set(k, a); next();
};
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.some((t) => now - t < 600000)) hits.delete(k); }, 600000).unref();

app.get("/api/data", (req, res) => res.json({ cfg: D.cfg, rests: D.rests, drivers: D.drivers }));

app.post("/api/orders", limit, (req, res) => {
  const b = req.body || {}, r = D.rests.find((x) => x.id === b.rest);
  if (!r) return res.status(400).json({ error: "المطعم مش موجود" });
  const cust = { name: str(b.cust && b.cust.name, 60), phone: str(b.cust && b.cust.phone, 20), addr: str(b.cust && b.cust.addr, 200), notes: str(b.cust && b.cust.notes, 200) };
  if (!cust.name || !cust.phone || !cust.addr) return res.status(400).json({ error: "اكتب الاسم والموبايل والعنوان" });
  let sub = 0; const items = [];
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const m = r.items[it.i], q = Math.floor(+it.q);
    if (!m || !(q >= 1 && q <= 50)) return res.status(400).json({ error: "صنف غلط" });
    sub += m[1] * q; items.push({ n: m[0], q, p: m[1] });
  }
  if (!items.length) return res.status(400).json({ error: "السلة فاضية" });
  const q = quote(r, sub);
  const o = { id: D.nid++, code: crypto.randomBytes(6).toString("hex"), rest: r.n, cust, items, sub, ...q, status: "new", time: Date.now(),
    custLoc: coord(b.cust && b.cust.lat, b.cust && b.cust.lng), restLoc: coord(r.lat, r.lng) };
  D.orders.push(o); save(); res.status(201).json(pub(o));
});

app.get("/api/track/:code", (req, res) => {
  const o = D.orders.find((x) => x.code === req.params.code);
  o ? res.json(pub(o)) : res.status(404).json({ error: "الطلب مش موجود" });
});

// القايمة بدون صور (تقيلة) — الصورة بتتجاب لوحدها من /photo. السائق بيشوف الشغل الجاري وآخر 12 ساعة بس.
app.get("/api/orders", need(), (req, res) => {
  const cut = Date.now() - 12 * 3600 * 1000;
  const list = req.role === "admin" ? D.orders : D.orders.filter((o) => o.status !== "done" || (o.doneAt || 0) > cut);
  res.json(list.map(({ photo, ...o }) => ({ ...o, hasPhoto: !!photo, code: req.role === "admin" ? o.code : undefined })));
});

app.get("/api/orders/:id/photo", need("admin"), (req, res) => {
  const o = D.orders.find((x) => x.id == req.params.id);
  o && o.photo ? res.json({ photo: o.photo }) : res.status(404).json({ error: "مفيش صورة" });
});

// السائق بيبعت موقعه الحي أثناء التوصيل
app.post("/api/orders/:id/loc", need(), (req, res) => {
  const o = D.orders.find((x) => x.id == req.params.id), c = coord(req.body.lat, req.body.lng);
  if (!o || o.status !== "taken" || !c) return res.status(400).json({ error: "تعذر تحديث الموقع" });
  o.loc = { ...c, t: Date.now() }; save(); res.json({ ok: true });
});

app.post("/api/orders/:id/take", need(), (req, res) => {
  const o = D.orders.find((x) => x.id == req.params.id), d = str(req.body.driver, 40);
  if (!o || o.status !== "new") return res.status(400).json({ error: "الطلب مش متاح" });
  if (!D.drivers.includes(d)) return res.status(400).json({ error: "سائق غير معروف" });
  o.status = "taken"; o.driver = d; save(); res.json({ ok: true });
});

app.post("/api/orders/:id/deliver", need(), (req, res) => {
  const o = D.orders.find((x) => x.id == req.params.id), p = req.body.photo;
  if (!o || o.status !== "taken") return res.status(400).json({ error: "الطلب مش شغال" });
  if (typeof p !== "string" || !p.startsWith("data:image/jpeg;base64,") || p.length > 600000)
    return res.status(400).json({ error: "صورة التسليم مطلوبة" });
  o.photo = p; o.status = "done"; o.doneAt = Date.now(); save(); res.json({ ok: true });
});

app.get("/api/admin/check", need("admin"), (req, res) => res.json({ ok: true }));

app.put("/api/admin", need("admin"), (req, res) => {
  const b = req.body || {};
  if (b.cfg) for (const k of Object.keys(D.cfg)) D.cfg[k] = Math.max(0, num(b.cfg[k], D.cfg[k]));
  if (Array.isArray(b.rests)) D.rests = b.rests.slice(0, 200).map((r, i) => ({
    id: num(r.id, Date.now() + i), n: str(r.n, 60), ...coord(r.lat, r.lng), e: str(r.e, 8) || "🍽️", d: Math.max(0, num(r.d, 1)), prep: Math.max(0, num(r.prep, 15)),
    items: (Array.isArray(r.items) ? r.items : []).slice(0, 200).map((x) => [str(x[0], 80), Math.max(0, num(x[1], 0)), TYPES.includes(x[2]) ? x[2] : "x"]) })).filter((r) => r.n);
  if (Array.isArray(b.drivers)) D.drivers = b.drivers.map((x) => str(x, 40)).filter(Boolean).slice(0, 100);
  save(); res.json({ ok: true });
});

app.listen(process.env.PORT || 3000, () => console.log("Site on port " + (process.env.PORT || 3000)));
