// cart モード評価: ASR 確定セグメント単位で送信。セグメント分割は --seg a(区切り文字)|b(全体1つ)|c(手動。無い発話は a)
import { parseArgs } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
import { CONFIG } from "./config.ts";
import { costUSD } from "./estimate.ts";
import { estimateCart } from "./cart.ts";
import { envFromProcess } from "./jev.ts";
import { loadDotenv } from "./env.ts";
import { loadCases, lastMentionEnd, pct, fmt, type Case, type Split } from "./eval-common.ts";
import { makeUnits } from "./ops-sim.ts";
import { CartEngine } from "../public/cart.js";

loadDotenv();
const { values: a } = parseArgs({ options: {
  mock: { type: "boolean" }, "no-cache": { type: "boolean" }, only: { type: "string" }, split: { type: "string", default: "dev" },
  seg: { type: "string", default: "a" }, json: { type: "string" }, trace: { type: "string" }, concurrency: { type: "string", default: "3" }, "skip-new": { type: "boolean" }, "no-prov": { type: "boolean" }, "no-early": { type: "boolean" }, "no-wordspec": { type: "boolean" }, "final-delay": { type: "string" }, ids: { type: "string" }, "no-spec": { type: "boolean" }, "ms-per-char": { type: "string", default: "140" }, "pause-ms": { type: "string", default: "700" },
} });
const env = envFromProcess({ ...(a.mock ? { mock: true } : {}) });
const hand: Record<string, string[]> = JSON.parse(readFileSync("data/cart_segments.json", "utf8"));
const num = (k: string, d: number) => Number(process.env[k] ?? d);
const C = { ...CONFIG, CART_STABLE_MS: Number(process.env.CART_T_STABLE ?? CONFIG.CART_STABLE_MS), CART_ITEM_MIN: num("CART_T_ITEM", CONFIG.CART_ITEM_MIN), CART_QTY_MIN: num("CART_T_QTY", CONFIG.CART_QTY_MIN), CART_KIND_MIN: num("CART_T_KIND", CONFIG.CART_KIND_MIN),
  CART_TARGET_MIN: num("CART_T_TARGET", CONFIG.CART_TARGET_MIN), CART_FIXQTY_MIN: num("CART_T_FIXQTY", CONFIG.CART_FIXQTY_MIN), CART_TO_MIN: num("CART_T_TO", CONFIG.CART_TO_MIN) };

export function segment(u: string, mode: string, id: string): string[] {
  if (mode === "b") return [u];
  if (mode === "c" && hand[id]) { if (hand[id].join("") !== u) throw new Error("hand segments mismatch " + id); return hand[id]; }
  return u.match(/[^、。…\s]*(?:[、。…]+|\s+|$)/g)!.filter((s) => s.length);
}

async function run(c: Case) {
  const segs = segment(c.utterance, a.seg!, c.id);
  const units = makeUnits(c.utterance, Number(a["ms-per-char"]), Number(a["pause-ms"]));
  // 静的イベント: interim（語ごと）と final（セグメント末尾 + ASR確定遅延）
  type Ev = { t: number; kind: "interim" | "final"; text: string };
  const evs: Ev[] = []; let off = 0;
  for (const s of segs) {
    const start = off; off += s.length;
    let prevEnd = 0;
    for (const u of units) {
      const ustart = u.t - (u.end - prevEnd) * Number(a["ms-per-char"]);
      if (u.end > start && u.end <= off) {
        for (let ch = Math.max(prevEnd, start) + 1; ch <= u.end; ch++) // 文字ごとに interim が伸びる（発話中は安定しない）。ポーズでだけ安定する
          evs.push({ t: ustart + (ch - prevEnd) * Number(a["ms-per-char"]) + C.CART_INTERIM_DELAY_MS, kind: "interim", text: c.utterance.slice(start, ch) });
      }
      prevEnd = u.end;
    }
    const u = units.find((u) => u.end >= off) ?? units[units.length - 1];
    evs.push({ t: u.t + Number(a["final-delay"] ?? CONFIG.CART_FINAL_DELAY_MS), kind: "final", text: s });
  }
  evs.sort((x, y) => x.t - y.t || (x.kind === "interim" ? -1 : 1));
  const sent: any[] = [];
  const eng = new CartEngine(C, (r: any) => sent.push(r));
  eng.speculate = !a["no-spec"]; eng.earlyOn = !a["no-early"]; eng.wordSpec = !a["no-wordspec"];
  let now = 0, k = 0, requests = 0, specReqs = 0, cost = 0, tokens = 0, dups = 0, overlap = 0;
  const candSet = new Set<string>(); const lats: number[] = []; const arrs: { t: number; id: number; ans: any }[] = [];
  const trace: string[] = [], snaps: { t: number; cart: Map<string, number> }[] = [];
  const showProv = !a["no-prov"];
  const drain = async () => {
    while (sent.length) {
      const r = sent.shift(); requests++; if (r.spec) specReqs++;
      const est = await estimateCart(r.cart, r.processed, r.text, env, { cache: !a["no-cache"] });
      for (const id of est.candidates) candSet.add(id);
      cost += costUSD(est.usage); if (!est.cached) live += costUSD(est.usage); tokens += est.usage.input_tokens; lats.push(est.latencyMs);
      arrs.push({ t: now + est.latencyMs, id: r.id, ans: est.ans });
    }
  };
  const snap = () => snaps.push({ t: now, cart: new Map((showProv ? eng.provisional : null) ?? eng.cart) });
  for (let g = 0; g < 4000 && (k < evs.length || arrs.length || eng.nextWake() != null); g++) {
    const nf = k < evs.length ? evs[k].t : Infinity;
    const wk = eng.nextWake() ?? Infinity;
    let ai = -1; for (let i = 0; i < arrs.length; i++) if (ai < 0 || arrs[i].t < arrs[ai].t) ai = i;
    const na = ai >= 0 ? arrs[ai].t : Infinity;
    now = Math.max(now, Math.min(nf, na, wk));
    if (wk <= nf && wk <= na) eng.tick(now);
    else if (na <= nf) { const x = arrs.splice(ai, 1)[0]; eng.onResponse(x.id, x.ans, now); }
    else { const e = evs[k++]; if (e.kind === "interim") eng.onInterim(e.text, now); else eng.addSegment(e.text, now); }
    eng.tick(now); snap(); await drain();
  }
  const exp = new Map(c.expected.map((e) => [e.id, e.qty]));
  const final = new Map<string, number>(eng.cart), wrong: string[] = [];
  for (const [id, q] of exp) if (final.get(id) !== q) wrong.push(`${id}: 期待${q} 実際${final.get(id) ?? "なし"}`);
  for (const [id, q] of final) if (!exp.has(id)) wrong.push(`${id}: 余計(x${q})`);
  const ghosts: { id: string; q: number; text: string }[] = [], seen = new Set<string>();
  const ghostItems: { id: string; q: number; text: string }[] = [], gSeen = new Set<string>();
  for (const ev of eng.events) {
    if (!ev.ans) { trace.push(`  t=${Math.round(ev.t)} ROLLBACK 「${ev.text}」 => ${JSON.stringify(Object.fromEntries(ev.cart))}`); continue; }
    if (ev.info.dup) dups++;
    const ai = ev.ans.new1.item, ft = ev.ans.fix.target;
    if (ai !== "none" && ai === ft && ev.ans.fix.kind !== "none") overlap++;
    for (const [id, q] of ev.cart) if (exp.get(id) !== q && !seen.has(id)) { seen.add(id); ghosts.push({ id, q, text: ev.text }); } // 旧ゴースト = midMismatch（途中状態が最終期待個数と違う。正当な中間状態も含む）
    for (const [id, q] of ev.cart) if (!exp.has(id) && lastMentionEnd(c.utterance, id) < 0 && !gSeen.has(id)) { gSeen.add(id); ghostItems.push({ id, q, text: ev.text }); } // 発話に一度も言及のない品目（期待に含まれるものは ASR 由来の正当な推定として除外）
    const A = ev.ans, f = (x: any) => `${x.item}${x.qty !== "none" ? "x" + x.qty : ""}(${x.p.toFixed(2)}/${x.qp.toFixed(2)})`;
    trace.push(`  t=${Math.round(ev.t)} 「${ev.text}」 new1=${f(A.new1)} new2=${f(A.new2)} new3=${f(A.new3)} fix=${A.fix.kind}(${A.fix.kp.toFixed(2)}) tgt=${A.fix.target}(${A.fix.tp.toFixed(2)}) q=${A.fix.qty}(${A.fix.qp.toFixed(2)}) to=${A.fix.to}(${A.fix.top.toFixed(2)})  => ${JSON.stringify(Object.fromEntries(ev.cart))}`);
  }
  const lags: number[] = [], dlags: number[] = [];
  for (const [id, q] of exp) {
    const end = lastMentionEnd(c.utterance, id); if (end < 0 || final.get(id) !== q) continue;
    const t0 = units.find((u) => u.end >= end)!.t;
    let bad = -1; eng.events.forEach((ev, i) => { if (ev.cart.get(id) !== q) bad = i; });
    const ev = eng.events[bad + 1]; if (ev) lags.push(Math.max(0, ev.t - t0));
    let sb = -1; snaps.forEach((sn, i) => { if (sn.cart.get(id) !== q) sb = i; });
    const sn = snaps[sb + 1]; if (sn) dlags.push(Math.max(0, sn.t - t0));
  }
  const f2c = eng.events.filter((ev) => ev.ans && !ev.early).map((ev) => ev.t - ev.finalAt);
  const early = eng.events.filter((ev) => ev.early).length, rollbacks = eng.events.filter((ev) => ev.rollback).length;
  const finalExtra = [...final.keys()].filter((id) => !exp.has(id));
  const candMiss = [...exp.keys()].filter((id) => !candSet.has(id));
  return { c, candMiss, ok: !wrong.length, wrong, ghosts, ghostItems, finalExtra, requests, specReqs, cost, tokens, lats, lags, dlags, f2c, early, rollbacks, dups, overlap, trace, segs };
}

let live = 0;
const cases = loadCases(a.only, a.split as Split).filter((c) => !a.ids || a.ids.split(",").includes(c.id)).filter((c) => !(a["skip-new"] && c.category.startsWith("new_")));
console.log(`[cart seg=${a.seg}] split=${a.split} ケース数=${cases.length} model=${env.model}`);
const res: Awaited<ReturnType<typeof run>>[] = new Array(cases.length);
let nx = 0;
await Promise.all(Array.from({ length: Number(a.concurrency) }, async () => { while (nx < cases.length) { const i = nx++; res[i] = await run(cases[i]); } }));
const sum = (f: (r: (typeof res)[number]) => number) => res.reduce((s, r) => s + f(r), 0);
const ok = res.filter((r) => r.ok).length, lags = res.flatMap((r) => r.lags), lats = res.flatMap((r) => r.lats);
console.log(`最終完全一致率      ${fmt((ok / res.length) * 100, 1)}% (${ok}/${res.length})`);
console.log(`ghostItems/発話     ${fmt(sum((r) => r.ghostItems.length) / res.length, 2)}（発話に言及のない品目がカートに出た）  finalExtra/発話 ${fmt(sum((r) => r.finalExtra.length) / res.length, 2)}  midMismatch/発話(旧ゴースト) ${fmt(sum((r) => r.ghosts.length) / res.length, 2)}`);
console.log(`final→commit 中央値 ${fmt(pct(res.flatMap((r) => r.f2c), 50))}ms / 項目の言い終わり→commit ${fmt(pct(lags, 50))}ms / →画面表示${a["no-prov"] ? "(確定のみ)" : "(仮表示込み)"} ${fmt(pct(res.flatMap((r) => r.dlags), 50))}ms  (n=${lags.length})  投機=${a["no-spec"] ? "OFF" : "ON"} final遅延=${a["final-delay"] ?? CONFIG.CART_FINAL_DELAY_MS}ms`);
console.log(`リクエスト遅延 p50/p95  ${fmt(pct(lats, 50))}ms / ${fmt(pct(lats, 95))}ms`);
console.log(`リクエスト/発話     ${fmt(sum((r) => r.requests) / res.length, 1)}（うち投機 ${fmt(sum((r) => r.specReqs) / res.length, 1)}）   1注文あたり ${fmt(sum((r) => r.tokens) / res.length)} tokens, $${(sum((r) => r.cost) / res.length).toFixed(5)}  合計 $${sum((r) => r.cost).toFixed(4)}`);
console.log(`早期確定 ${sum((r) => r.early)} 回 / ロールバック ${sum((r) => r.rollbacks)} 回（${fmt((sum((r) => r.rollbacks) / Math.max(1, sum((r) => r.early))) * 100, 0)}%） 早期確定=${a["no-early"] ? "OFF" : "ON"}`);
console.log(`二重計上(新規X かつ X の個数変更) ${sum((r) => r.dups)} 回 / 新規X と X への訂正が同一回答 ${sum((r) => r.overlap)} 回`);
console.log(`今回の実支出(キャッシュ外) $${live.toFixed(4)}`);
console.log(`order01: ${res.filter((r) => r.c.id.startsWith("order01")).map((r) => `${r.c.id}=${r.ok ? "OK" : "NG"}`).join(" ") || "(なし)"}`);
for (const r of res.filter((r) => !r.ok)) { console.log(`- [${r.c.id}] ${r.c.utterance}  |${r.segs.join("|")}|`); r.wrong.forEach((w) => console.log(`    ${w}`)); }
if (a.trace) for (const r of res.filter((r) => r.c.id.includes(a.trace!))) { console.log(`\n== trace ${r.c.id}`); r.trace.forEach((l) => console.log(l)); }

if (a.json) {
  writeFileSync(a.json, JSON.stringify({
    n: res.length, ok, ghostsPerUtt: sum((r) => r.ghosts.length) / res.length, midMismatchPerUtt: sum((r) => r.ghosts.length) / res.length,
    ghostItemsPerUtt: sum((r) => r.ghostItems.length) / res.length, finalExtraPerUtt: sum((r) => r.finalExtra.length) / res.length,
    tokensPerReq: sum((r) => r.tokens) / Math.max(1, sum((r) => r.requests)), latP50: pct(lats, 50), latP90: pct(lats, 90),
    candidateMisses: res.flatMap((r) => r.candMiss.map((item) => ({ id: r.c.id, item }))),
    ghostItemCases: res.flatMap((r) => r.ghostItems.map((g) => ({ id: r.c.id, item: g.id, text: g.text }))), requests: sum((r) => r.requests), cost: sum((r) => r.cost), live,
    failures: res.filter((r) => !r.ok).map((r) => ({ id: r.c.id, utterance: r.c.utterance, segs: r.segs, wrong: r.wrong })),
  }));
}
