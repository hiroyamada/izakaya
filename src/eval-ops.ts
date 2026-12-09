// ops モード評価 CLI。変種: OPS_VARIANT=A(既定: tail全体)|B(目印選択)|C(接頭辞ファンアウト)、OPS_REPLACE=1 で置換op。
import { parseArgs } from "node:util";
import { CONFIG } from "./config.ts";
import { MENU } from "./menu.ts";
import { estimateOp, estimateOpB } from "./ops.ts";
import { envFromProcess } from "./jev.ts";
import { loadDotenv } from "./env.ts";
import { loadCases, pct, fmt, type Split } from "./eval-common.ts";
import { simulate, type SimOpts, type Variant } from "./ops-sim.ts";

loadDotenv();
const { values: a } = parseArgs({
  options: {
    mock: { type: "boolean" }, model: { type: "string" }, "no-cache": { type: "boolean" }, only: { type: "string" },
    concurrency: { type: "string", default: "3" }, "ms-per-char": { type: "string", default: "140" },
    "pause-ms": { type: "string", default: "700" }, trace: { type: "string" }, raw: { type: "string" },
    split: { type: "string", default: "dev" }, variant: { type: "string" }, tau: { type: "string", default: "0.5" },
    "tau-silence": { type: "string", default: "0.5" }, "max-n": { type: "string", default: "12" }, dump: { type: "string" }, list: { type: "boolean" }, thr: { type: "string" }, "thr-sil": { type: "string" }, drop: { type: "string" },
  },
});
const env = envFromProcess({ ...(a.mock ? { mock: true } : {}), ...(a.model ? { model: a.model } : {}) });
const REPLACE = process.env.OPS_REPLACE === "1";
const variant = ((a.variant ?? process.env.OPS_VARIANT ?? "A").toUpperCase()) as Variant;
const opts: SimOpts = { variant, replace: REPLACE, env, cache: !a["no-cache"], msPerChar: Number(a["ms-per-char"]), pauseMs: Number(a["pause-ms"]),
  tau: Number(a.tau), tauSilence: Number(a["tau-silence"]), maxN: Number(a["max-n"]),
  ...(a.thr ? { thr: Number(a.thr) } : {}), ...(a["thr-sil"] ? { thrSil: Number(a["thr-sil"]) } : {}),
  drop: a.drop ? { lo: Number(a.drop.split(",")[0]), delta: Number(a.drop.split(",")[1] ?? 0.25) } : null };
const label = `ops ${variant}, OPS_REPLACE=${REPLACE ? 1 : 0}${variant === "B" ? `, tau=${opts.tau}/${opts.tauSilence}` : ""}${variant === "C" ? `, N=${opts.maxN}` : ""}${opts.thr ? `, thr=${opts.thr}` : ""}${opts.drop ? `, drop=${a.drop}` : ""}`;

if (a.raw) { // 指定した断片に対する生の応答を表示
  const r: any = variant === "B" ? await estimateOpB(a.raw, env, { replace: REPLACE, cache: false }) : await estimateOp(a.raw, env, { replace: REPLACE, cache: false });
  console.log(label, "tail:", a.raw);
  console.log(JSON.stringify({ ...r, usage: undefined, raw: undefined }, null, 1));
  process.exit(0);
}

const cases = loadCases(a.only, a.split as Split);
console.log(env.mock ? "*** MOCK モード: 擬似 Jev。数値は精度の指標になりません ***" : `model=${env.model} base=${env.baseURL ?? "https://api.typesafe.ai"}`);
console.log(`[${label}] split=${a.split} ケース数=${cases.length} 品目数=${MENU.length} 発話速度=${opts.msPerChar}ms/字 沈黙=${opts.pauseMs}ms 無音検出=${CONFIG.OPS_SILENCE_MS}ms\n`);

const results: Awaited<ReturnType<typeof simulate>>[] = new Array(cases.length);
let next = 0;
await Promise.all(Array.from({ length: Number(a.concurrency) }, async () => {
  while (next < cases.length) { const i = next++; results[i] = await simulate(cases[i], opts); }
}));

const okN = results.filter((r) => r.ok).length;
const sum = (f: (r: (typeof results)[number]) => number) => results.reduce((s, r) => s + f(r), 0);
const lags = results.flatMap((r) => r.lags), lats = results.flatMap((r) => r.latencies);
console.log("== カテゴリ別 正解率 ==");
for (const cat of [...new Set(cases.map((c) => c.category))]) {
  const rs = results.filter((r) => r.c.category === cat);
  console.log(`  ${cat.padEnd(16)} ${rs.filter((r) => r.ok).length}/${rs.length}`);
}
console.log("\n== 指標 ==");
console.log(`最終完全一致率      ${fmt((okN / results.length) * 100, 1)}% (${okN}/${results.length})`);
console.log(`ゴースト/発話       ${fmt(sum((r) => r.ghosts.length) / results.length, 2)}`);
console.log(`反映遅延 中央値     ${fmt(pct(lags, 50))}ms (p95 ${fmt(pct(lags, 95))}ms, n=${lags.length})`);
console.log(`リクエスト遅延 p50/p95  ${fmt(pct(lats, 50))}ms / ${fmt(pct(lats, 95))}ms (n=${lats.length})`);
console.log(`リクエスト/発話     ${fmt(sum((r) => r.requests) / results.length, 1)}   適用op/発話 ${fmt(sum((r) => r.ops) / results.length, 1)}`);
console.log(`1注文あたり         ${fmt(sum((r) => r.tokens) / results.length)} input tokens, $${(sum((r) => r.cost) / results.length).toFixed(5)}   合計 $${sum((r) => r.cost).toFixed(4)}   今回の実支出(キャッシュ外) $${sum((r) => r.liveCost).toFixed(4)}`);
console.log(`order01: ${results.filter((r) => r.c.id.startsWith("order01")).map((r) => `${r.c.id}=${r.ok ? "OK" : "NG"}`).join(" ") || "(この split には無し)"}`);
if (a.list) console.log("IDs OK: " + results.filter((r) => r.ok).map((r) => r.c.id).join(" "));
const fails = results.filter((r) => !r.ok);
if (fails.length) {
  console.log("\n== 失敗 ==");
  for (const r of fails) { console.log(`- [${r.c.id}] ${r.c.utterance}`); r.wrong.forEach((w) => console.log(`    ${w}`)); }
}
const gh = results.filter((r) => r.ghosts.length);
if (gh.length) {
  console.log("\n== ゴースト ==");
  for (const r of gh) for (const g of r.ghosts) console.log(`- [${r.c.id}] ${g.id} x${g.qty} at t=${Math.round(g.t)}ms (断片「${g.text}」)`);
}
if (a.trace) for (const r of results.filter((r) => r.c.id.includes(a.trace!))) { console.log(`\n== trace ${r.c.id}: ${r.c.utterance}`); r.trace.forEach((l) => console.log(l)); }
if (a.dump) (await import("node:fs")).writeFileSync(a.dump, JSON.stringify(results.map((r) => ({ id: r.c.id, ok: r.ok, reqLog: r.reqLog })), null, 0));
