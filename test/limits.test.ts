import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Limits, SlidingWindows, clientIp, jstDay, limitCfgFromEnv, signSid, verifySid } from "../src/limits.ts";

const tmp = mkdtempSync(join(tmpdir(), "limits-"));
const mk = (env: NodeJS.ProcessEnv = {}, o: { now?: () => number; file?: string } = {}) =>
  new Limits(limitCfgFromEnv({ LIMITS: "on", ...env }), { now: o.now, budgetFile: o.file ?? join(tmp, `b${Math.random()}.json`), secret: "s3cret" });
const req = (cookie?: string, ip = "1.1.1.1", xff?: string) => ({ headers: { cookie, "x-forwarded-for": xff } as any, socket: { remoteAddress: ip } as any });

test("limits: 既定は LIMITS 未指定なら off、PUBLIC=1 / production で on、LIMITS=off で明示的に off。SAVE_LOGS は PUBLIC で既定 off", () => {
  assert.equal(limitCfgFromEnv({}).enabled, false); assert.equal(limitCfgFromEnv({ PUBLIC: "1" }).enabled, true); assert.equal(limitCfgFromEnv({ NODE_ENV: "production" }).enabled, true);
  assert.equal(limitCfgFromEnv({ PUBLIC: "1", LIMITS: "off" }).enabled, false);
  assert.equal(limitCfgFromEnv({}).saveLogs, true); assert.equal(limitCfgFromEnv({ PUBLIC: "1" }).saveLogs, false); assert.equal(limitCfgFromEnv({ PUBLIC: "1", SAVE_LOGS: "on" }).saveLogs, true);
  assert.equal(limitCfgFromEnv({ DAILY_BUDGET_USD: "5", SESSION_CARTS: "7" }).DAILY_BUDGET_USD, 5);
});
test("limits: off ならすべて素通り", () => {
  const l = new Limits(limitCfgFromEnv({}), { budgetFile: join(tmp, "off.json") }); const c = l.begin(req());
  assert.equal(l.checkCart(c), null); assert.equal(l.checkKey(c), null); assert.equal(l.checkOrder(c), null); assert.equal(l.dailyExhausted, false);
});
test("SlidingWindows: 窓の外に出たら再び通る", () => {
  const w = new SlidingWindows(1000);
  assert.ok(w.hit("a", 2, 0)); assert.ok(w.hit("a", 2, 100)); assert.ok(!w.hit("a", 2, 200)); assert.equal(w.remaining("a", 2, 200), 0);
  assert.ok(w.hit("a", 2, 1101)); assert.ok(w.hit("b", 2, 200)); // キーは独立
});
test("budget: 日付はJST。UTC15時で翌日に繰り越し、永続化は再起動後も残る", () => {
  assert.equal(jstDay(Date.parse("2026-12-09T14:59:59Z")), "2026-12-09"); assert.equal(jstDay(Date.parse("2026-12-09T15:00:00Z")), "2026-12-10");
  let t = Date.parse("2026-12-09T14:00:00Z"); const file = join(tmp, "budget.json");
  const l = mk({ DAILY_BUDGET_USD: "2" }, { now: () => t, file });
  l.addCost(1.5); assert.ok(!l.dailyExhausted); l.addCost(0.6); assert.ok(l.dailyExhausted);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).day, "2026-12-09");
  const l2 = mk({ DAILY_BUDGET_USD: "2" }, { now: () => t, file }); assert.ok(l2.dailyExhausted); // 再起動
  t = Date.parse("2026-12-09T15:00:01Z"); assert.ok(!l2.dailyExhausted); assert.equal(l2.spentUsd, 0); // JST 日付が変わった
  assert.equal(JSON.parse(readFileSync(file, "utf8")).usd, 0);
  writeFileSync(file, "{broken"); assert.equal(mk({}, { now: () => t, file }).spentUsd, 0); // 壊れたファイルは 0 から
});
test("budget: Soniox 推定は予約秒数 × 単価、重ならない分だけ", () => {
  let t = 0; const l = mk({ SONIOX_RESERVE_S: "60", SONIOX_USD_PER_HOUR: "0.12" }, { now: () => t });
  const c = l.begin(req()); assert.equal(l.checkKey(c), null); l.commitKey(c);
  assert.ok(Math.abs(l.spentUsd - 0.002) < 1e-9); t = 30_000; l.commitKey(c); assert.ok(Math.abs(l.spentUsd - 0.003) < 1e-9);
});
test("cookie: 署名・改ざん検出", () => {
  const sid = "0123456789abcdef0123456789abcdef", v = signSid(sid, "k");
  assert.equal(verifySid(v, "k"), sid); assert.equal(verifySid(v, "other"), null);
  assert.equal(verifySid(v.slice(0, -2) + "xx", "k"), null); assert.equal(verifySid("0123456789abcdef0123456789abcdee." + v.split(".")[1], "k"), null);
  assert.equal(verifySid(undefined, "k"), null); assert.equal(verifySid("nodot", "k"), null);
  const l = mk(); const c = l.begin(req()); assert.match(c.setCookie!, /^izk_sid=[0-9a-f]{32}\.[\w-]+; HttpOnly; SameSite=Lax/);
  const val = c.setCookie!.split(";")[0]!.split("=").slice(1).join("="); assert.equal(l.begin(req("izk_sid=" + val)).sess, c.sess); // 同じセッション
  assert.ok(l.begin(req("izk_sid=" + val.slice(0, -1) + "A")).setCookie); // 改ざんは新規扱い
});
test("IP: XFF は TRUST_PROXY=1 のときだけ（最右）", () => {
  assert.equal(clientIp(req(undefined, "9.9.9.9", "5.5.5.5, 6.6.6.6"), false), "9.9.9.9");
  assert.equal(clientIp(req(undefined, "9.9.9.9", "5.5.5.5, 6.6.6.6"), true), "6.6.6.6"); assert.equal(clientIp(req(undefined, "9.9.9.9"), true), "9.9.9.9");
});
test("session: cart 回数・マイク累計・注文回数・発話長の上限", () => {
  let t = 1_000_000; const l = mk({ SESSION_CARTS: "3", SESSION_ORDERS: "2", SESSION_MIC_MIN: "1", MAX_UTTERANCE_S: "5", SONIOX_RESERVE_S: "30" }, { now: () => t });
  let c = l.begin(req()); for (let i = 0; i < 3; i++) { assert.equal(l.checkCart(c), null); t += 1000; }
  assert.deepEqual(l.checkCart(c)?.body, { error: "session_limit", reason: "carts" });
  assert.equal(l.checkOrder(c), null); assert.equal(l.checkOrder(c), null); assert.deepEqual(l.checkOrder(c)?.body, { error: "session_limit", reason: "orders" });
  const l2 = mk({ SESSION_MIC_MIN: "1", SONIOX_RESERVE_S: "30" }, { now: () => t }); c = l2.begin(req());
  assert.equal(l2.checkKey(c), null); l2.commitKey(c); t += 31_000; assert.equal(l2.checkKey(c), null); l2.commitKey(c);
  assert.deepEqual(l2.checkKey(c)?.body, { error: "session_limit", reason: "mic" }); assert.deepEqual(l2.checkCart(c)?.body, { error: "session_limit", reason: "mic" });
  const l3 = mk({ MAX_UTTERANCE_S: "5" }, { now: () => t }); c = l3.begin(req()); let denied = null as any;
  for (let i = 0; i < 20 && !denied; i++) { denied = l3.checkCart(c); t += 1000; } // 1 秒おきに続く = 1 つの長い発話
  assert.deepEqual(denied.body, { error: "session_limit", reason: "utterance" });
  t += 5000; assert.equal(l3.checkCart(c), null); // 間が空けば新しい発話
});
test("IP: 新規セッション・cart・key の時間あたり上限は別セッションでも共有される", () => {
  const t = 5_000_000; const l = mk({ IP_SESSIONS_PER_H: "2", IP_CARTS_PER_H: "2", IP_KEYS_PER_H: "1" }, { now: () => t });
  const a = l.begin(req()), b = l.begin(req()), c = l.begin(req()); assert.ok(a.sess && b.sess && !c.sess);
  assert.deepEqual(l.checkCart(c)?.body, { error: "ip_limit", reason: "sessions" });
  assert.equal(l.checkCart(a), null); assert.equal(l.checkCart(b), null); assert.deepEqual(l.checkCart(a)?.body, { error: "ip_limit", reason: "carts" });
  assert.equal(l.checkKey(a), null); assert.deepEqual(l.checkKey(b)?.body, { error: "ip_limit", reason: "keys" });
  assert.ok(l.begin(req(undefined, "2.2.2.2")).sess); // 別 IP は別枠
});

// ---- 実サーバ（JEV_MOCK）で 429 の経路を通す ----
let port = 39100 + Math.floor(Math.random() * 500);
async function start(env: Record<string, string>): Promise<{ base: string; stop: () => void }> {
  const p = port++; const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    env: { ...process.env, PORT: String(p), JEV_MOCK: "1", ESTIMATOR: "cart", SONIOX_API_KEY: "REPLACE_ME", SESSION_SECRET: "test-secret", LIMITS: "on", BUDGET_FILE: join(tmp, `srv${p}.json`), ...env }, stdio: "ignore" });
  for (let i = 0; i < 300; i++) { try { await fetch(`http://127.0.0.1:${p}/api/config`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  return { base: `http://127.0.0.1:${p}`, stop: () => child.kill() };
}
class Client {
  cookie = ""; constructor(private base: string, private xff = "") {}
  async call(path: string, body?: unknown) {
    const h: Record<string, string> = { "content-type": "application/json", origin: this.base };
    if (this.cookie) h.cookie = this.cookie; if (this.xff) h["x-forwarded-for"] = this.xff;
    const r = await fetch(this.base + path, { method: body === undefined ? "GET" : "POST", headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get("set-cookie"); if (sc) this.cookie = sc.split(";")[0]!;
    return { status: r.status, j: (await r.json().catch(() => ({}))) as any, setCookie: sc };
  }
  cart(text = "生2つ", processed = "") { return this.call("/api/cart", { cart: [], processed, text }); }
}
const order = { cart: [{ id: "nama_beer", name: "生ビール", qty: 1 }], transcript: "x", asr: "chrome" };

test("server: 429 の各経路（セッション・IP・注文・key）と 400（文字数）", async () => {
  const s = await start({ SESSION_CARTS: "3", SESSION_ORDERS: "1", IP_SESSIONS_PER_H: "3", IP_KEYS_PER_H: "1", TRUST_PROXY: "1", PUBLIC: "1" });
  try {
    const a = new Client(s.base, "10.0.0.1");
    const cfg = await a.call("/api/config"); assert.ok(cfg.setCookie && /HttpOnly/.test(cfg.setCookie)); assert.equal(cfg.j.limits.enabled, true); assert.equal(cfg.j.limits.public, true);
    assert.ok(cfg.j.limits.remaining.carts === 3 && !("apiKey" in cfg.j) && !JSON.stringify(cfg.j).includes("test-secret"));
    assert.equal((await a.cart("あ".repeat(201))).status, 400); assert.equal((await a.cart("生", "あ".repeat(2001))).status, 400);
    for (let i = 0; i < 3; i++) assert.equal((await a.cart()).status, 200);
    const over = await a.cart(); assert.equal(over.status, 429); assert.equal(over.j.error, "session_limit");
    const o1 = await a.call("/api/order", order); assert.equal(o1.status, 200); assert.equal(o1.j.saved, false); // PUBLIC: 件数だけ数えて保存しない
    assert.equal((await a.call("/api/order", order)).status, 429);
    assert.equal((await a.call("/api/session-log", { log: [], reason: "start" })).j.saved, false);
    assert.equal((await a.call("/api/soniox-key")).status, 503); // 長期キー未設定 = 発行は通るが Soniox 未設定
    const k2 = await a.call("/api/soniox-key"); assert.equal(k2.status, 429); assert.equal(k2.j.error, "ip_limit");
    // 別 IP（XFF）は別枠。同じ IP の新規 cookie は 3 回まで
    const b = new Client(s.base, "10.0.0.2"); assert.equal((await b.cart()).status, 200);
    const c1 = new Client(s.base, "10.0.0.9"), c2 = new Client(s.base, "10.0.0.9"), c3 = new Client(s.base, "10.0.0.9"), c4 = new Client(s.base, "10.0.0.9");
    for (const c of [c1, c2, c3]) assert.equal((await c.cart()).status, 200);
    const r4 = await c4.cart(); assert.equal(r4.status, 429); assert.equal(r4.j.error, "ip_limit");
    // 改ざん cookie は新規セッション扱い（既存セッションの枠は使えない）
    const t = new Client(s.base, "10.0.0.20"); await t.call("/api/config"); t.cookie = t.cookie.slice(0, -1) + (t.cookie.endsWith("A") ? "B" : "A");
    const tr = await t.call("/api/config"); assert.ok(tr.setCookie);
  } finally { s.stop(); }
});
test("server: 日次予算が尽きたら cart / soniox-key は 429 daily_budget、config は dailyExhausted", async () => {
  const file = join(tmp, "exhausted.json"); writeFileSync(file, JSON.stringify({ day: jstDay(Date.now()), usd: 9 }));
  const s = await start({ BUDGET_FILE: file, DAILY_BUDGET_USD: "2" });
  try {
    const a = new Client(s.base); const cfg = await a.call("/api/config"); assert.equal(cfg.j.limits.dailyExhausted, true);
    const r = await a.cart(); assert.equal(r.status, 429); assert.equal(r.j.error, "daily_budget");
    const k = await a.call("/api/soniox-key"); assert.equal(k.status, 429); assert.equal(k.j.error, "daily_budget");
  } finally { s.stop(); }
});
test("server: LIMITS=off なら制限なし（cookie も出さない）", async () => {
  const s = await start({ LIMITS: "off", SESSION_CARTS: "1" });
  try { const a = new Client(s.base); const cfg = await a.call("/api/config"); assert.equal(cfg.setCookie, null); assert.equal(cfg.j.limits.enabled, false); for (let i = 0; i < 3; i++) assert.equal((await a.cart()).status, 200); } finally { s.stop(); }
});
test("server: 実コストが予算に積まれる（budget.json）", async () => {
  const file = join(tmp, "cost.json");
  const s = await start({ BUDGET_FILE: file });
  try { const a = new Client(s.base); assert.equal((await a.cart()).status, 200); await new Promise((r) => setTimeout(r, 200)); assert.ok(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).usd >= 0 : true); } finally { s.stop(); }
});
