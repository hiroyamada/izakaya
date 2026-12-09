import { createServer } from "node:http";
import { readFile, appendFile, mkdir, writeFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "./config.ts";
import { MENU } from "./menu.ts";
import { estimate as estimateFull, costUSD } from "./estimate.ts";
import { Limits, limitCfgFromEnv, type Denied } from "./limits.ts";
import { estimateDecomp } from "./decomp.ts";
import { estimateCart } from "./cart.ts";
const estimate = process.env.ESTIMATOR === "decomp" ? estimateDecomp : estimateFull;
import { envFromProcess } from "./jev.ts";
import { loadDotenv } from "./env.ts";
import { estimateOp } from "./ops.ts";
import { mintTempKey, sonioxMasterKey, sonioxTerms, SonioxConfigError } from "./soniox.ts";

loadDotenv();
const env = envFromProcess();
const ESTIMATOR = process.env.ESTIMATOR === "ops" ? "ops" : process.env.ESTIMATOR === "decomp" ? "decomp" : process.env.ESTIMATOR === "cart" ? "cart" : "full";
const OPS_REPLACE = process.env.OPS_REPLACE === "1";
const PORT = Number(process.env.PORT ?? 3000);
const LCFG = limitCfgFromEnv();
const L = new Limits(LCFG, { budgetFile: process.env.BUDGET_FILE ?? fileURLToPath(new URL("../logs/budget.json", import.meta.url)), secret: process.env.SESSION_SECRET });
const deny = (res: import("node:http").ServerResponse, d: Denied) => json(res, d.status, d.body);
/** 1リクエスト1行の JSON ログ（logs/requests.jsonl）。ヘッダやキーは記録しない。 */
const LOG_DIR = fileURLToPath(new URL("../logs/", import.meta.url));
async function logReq(rec: Record<string, unknown>) {
  if (!LCFG.saveLogs) return; // 公開時は発話本文を保存しない
  try {
    await mkdir(LOG_DIR, { recursive: true });
    await appendFile(LOG_DIR + "requests.jsonl", JSON.stringify({ ts: new Date().toISOString(), estimator: ESTIMATOR, mock: env.mock, ...rec }) + "\n");
  } catch { /* ログ失敗で本処理は止めない */ }
}
const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".json": "application/json",
};

function json(res: import("node:http").ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Origin ヘッダが Host と一致する（同一オリジン）リクエストだけ許可 */
function sameOrigin(req: import("node:http").IncomingMessage): boolean {
  const origin = req.headers.origin, host = req.headers.host;
  try { return !!origin && !!host && new URL(origin).host === host; } catch { return false; }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    const ctx = L.begin(req); // 署名つき cookie のセッション（無ければ発行）。静的ファイルでも cookie だけは付ける
    if (ctx.setCookie && (url.pathname === "/" || url.pathname.startsWith("/api/"))) res.setHeader("set-cookie", ctx.setCookie);
    if (req.method === "POST" && url.pathname === "/api/estimate") {
      let raw = "";
      for await (const c of req) { raw += c; if (raw.length > 20000) return json(res, 413, { error: "too large" }); }
      const { transcript } = JSON.parse(raw || "{}") as { transcript?: string };
      if (typeof transcript !== "string") return json(res, 400, { error: "transcript required" });
      if (!transcript.trim()) return json(res, 200, { items: [], usage: { input_tokens: 0 }, latencyMs: 0, mock: env.mock });
      if (transcript.length > LCFG.MAX_PROCESSED_CHARS) return json(res, 400, { error: "text too long" });
      const dn = L.checkCart(ctx); if (dn) return deny(res, dn);
      const r: any = await estimate(transcript, env);
      if (r.usage) L.addCost(costUSD(r.usage));
      void logReq({ mode: ESTIMATOR === "decomp" ? "decomp" : "full", text: transcript, latencyMs: r.latencyMs, cached: r.cached, usage: r.usage,
        items: (r.items ?? []).filter((i: any) => i.men >= 0.3 || i.qty).map((i: any) => ({ id: i.id, men: i.men, qty: i.qty, qtyProb: i.qtyProb, positive: i.positive })) });
      return json(res, 200, r);
    }
    if (req.method === "POST" && url.pathname === "/api/order") {
      // 注文確定（デモ: ファイルに書くだけ）。同一オリジンのみ。ヘッダやキーは保存しない。
      if (!sameOrigin(req)) return json(res, 403, { error: "same-origin only" });
      const dn = L.checkOrder(ctx); if (dn) return deny(res, dn);
      if (!LCFG.saveLogs) { req.resume(); return json(res, 200, { ok: true, saved: false }); } // 公開時は件数だけ数えて保存しない
      const chunks: Buffer[] = []; let size = 0;
      for await (const c of req) { size += (c as Buffer).length; if (size > 200_000) return json(res, 413, { error: "too large" }); chunks.push(c as Buffer); }
      let body: any;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return json(res, 400, { error: "invalid json" }); }
      if (!Array.isArray(body?.cart) || !body.cart.length) return json(res, 400, { error: "cart required" });
      const cart = body.cart.slice(0, 200).map((x: any) => ({ id: String(x?.id ?? "").slice(0, 80), name: String(x?.name ?? "").slice(0, 120), qty: Number(x?.qty) || 0 }));
      const rec = { savedAt: new Date().toISOString(), asr: body.asr === "soniox" ? "soniox" : "chrome", cart, transcript: typeof body.transcript === "string" ? body.transcript.slice(0, 20000) : "" };
      const dir = fileURLToPath(new URL("../logs/orders/", import.meta.url));
      await mkdir(dir, { recursive: true });
      const name = `${rec.savedAt.replace(/[:.]/g, "-")}.json`;
      await writeFile(dir + name, JSON.stringify(rec, null, 1));
      return json(res, 200, { ok: true, file: name });
    }
    if (req.method === "POST" && url.pathname === "/api/session-log") {
      // 同一オリジンのみ（tailnet から届くため）。ヘッダやキーは保存しない。本文は 2MB まで。
      if (!sameOrigin(req)) return json(res, 403, { error: "same-origin only" });
      if (!LCFG.saveLogs) { req.resume(); return json(res, 200, { ok: true, saved: false }); }
      const chunks: Buffer[] = []; let size = 0;
      for await (const c of req) { size += (c as Buffer).length; if (size > 2 * 1024 * 1024) return json(res, 413, { error: "too large (max 2MB)" }); chunks.push(c as Buffer); }
      let body: any;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return json(res, 400, { error: "invalid json" }); }
      if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.log)) return json(res, 400, { error: "log array required" });
      const reason = ["start", "reset", "unload", "order"].includes(body.reason) ? body.reason : null;
      if (!reason) return json(res, 400, { error: "reason must be start|reset|unload|order" });
      const rec = { savedAt: new Date().toISOString(), reason, asr: body.asr === "soniox" ? "soniox" : "chrome", note: typeof body.note === "string" ? body.note.slice(0, 2000) : "",
        exportedAt: body.exportedAt, model: body.model, estimator: body.estimator, cart: body.cart, processed: body.processed, config: body.config, log: body.log };
      const dir = fileURLToPath(new URL("../logs/sessions/", import.meta.url));
      await mkdir(dir, { recursive: true });
      const name = `${rec.savedAt.replace(/[:.]/g, "-")}_${reason}.json`;
      await writeFile(dir + name, JSON.stringify(rec, null, 1));
      return json(res, 200, { ok: true, file: name });
    }
    if (req.method === "POST" && url.pathname === "/api/cart") {
      let raw = "";
      for await (const c of req) { raw += c; if (raw.length > 20000) return json(res, 413, { error: "too large" }); }
      const body = JSON.parse(raw || "{}") as { cart?: [string, number][]; processed?: string; text?: string; spec?: boolean };
      const { cart, processed, text } = body;
      if (typeof text !== "string" || !text.trim() || !Array.isArray(cart)) return json(res, 400, { error: "cart and text required" });
      if (text.length > LCFG.MAX_SEGMENT_CHARS || (processed ?? "").length > LCFG.MAX_PROCESSED_CHARS) return json(res, 400, { error: "text too long" });
      const dn = L.checkCart(ctx); if (dn) return deny(res, dn);
      const t0 = Date.now();
      const r = await estimateCart(cart, processed ?? "", text, env);
      L.addCost(costUSD(r.usage)); // 予算は実コスト（usage.cost、無ければ入力トークン換算）
      void logReq({ mode: "cart", spec: body.spec === true, cart, processed: processed ?? "", text, ans: r.ans, candidates: r.candMode === "all" ? "all" : r.candidates, candMode: r.candMode, latencyMs: r.latencyMs, wallMs: Date.now() - t0, cached: r.cached, usage: r.usage });
      return json(res, 200, r);
    }
    if (req.method === "POST" && url.pathname === "/api/op") {
      let raw = "";
      for await (const c of req) { raw += c; if (raw.length > 20000) return json(res, 413, { error: "too large" }); }
      const { tail } = JSON.parse(raw || "{}") as { tail?: string };
      if (typeof tail !== "string" || !tail.trim()) return json(res, 400, { error: "tail required" });
      const dn = L.checkCart(ctx); if (dn) return deny(res, dn);
      try {
        const r: any = await estimateOp(tail, env, { replace: OPS_REPLACE });
        if (r.usage) L.addCost(costUSD(r.usage));
        void logReq({ mode: "ops", text: tail, op: r.op, item: r.item, qty: r.qty, from: r.from, complete: r.complete, latencyMs: r.latencyMs, cached: r.cached, usage: r.usage });
        return json(res, 200, r);
      } catch (e: any) {
        if (e?.status === 429) return json(res, 429, { error: "rate limited", retryAfterMs: e.retryAfterMs });
        throw e;
      }
    }
    if (req.method === "GET" && url.pathname === "/api/config") {
      // キーは絶対に返さない
      return json(res, 200, { estimator: ESTIMATOR, opsReplace: OPS_REPLACE, menu: MENU.map((m) => ({ id: m.id, name: m.name, category: m.category, aliases: m.aliases })), config: CONFIG, menuCount: MENU.length, mock: env.mock, model: env.model,
        endpoint: env.mock ? "mock" : env.baseURL ?? "https://api.typesafe.ai",
        soniox: { configured: !!sonioxMasterKey(), model: CONFIG.SONIOX_MODEL, terms: sonioxTerms() }, limits: L.status(ctx) });
    }
    if (req.method === "GET" && url.pathname === "/api/soniox-key") {
      // 一時キーだけを返す（長期キーは絶対に返さない・ログに出さない）
      const dn = L.checkKey(ctx); if (dn) return deny(res, dn);
      try {
        const k = await mintTempKey();
        L.commitKey(ctx);
        res.setHeader("cache-control", "no-store");
        return json(res, 200, { apiKey: k.apiKey, expiresAt: k.expiresAt, wsUrl: CONFIG.SONIOX_WS_URL, model: CONFIG.SONIOX_MODEL });
      } catch (e: any) {
        if (e instanceof SonioxConfigError) return json(res, e.status, { error: e.message });
        return json(res, 502, { error: "Soniox の一時キー発行に失敗しました" });
      }
    }
    if (req.method === "GET") {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = join(PUBLIC, normalize(rel).replace(/^(\.\.[/\\])+/, ""));
      if (!file.startsWith(PUBLIC)) return json(res, 403, { error: "forbidden" });
      const body = await readFile(file);
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
      return res.end(body);
    }
    json(res, 404, { error: "not found" });
  } catch (e: any) {
    if (e?.code === "ENOENT") return json(res, 404, { error: "not found" });
    console.error(e);
    json(res, 500, { error: String(e?.message ?? e) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`http://localhost:${PORT}  ${env.mock ? "[MOCK モード: 本物の Jev ではありません]" : `model=${env.model} base=${env.baseURL ?? "https://api.typesafe.ai"}`}`);
});
