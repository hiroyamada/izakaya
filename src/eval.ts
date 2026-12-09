// 評価: 発話を数語ずつ伸ばしながら本番と同じパイプライン(送信制御→推定→表示安定化)に流す。
// 時間は仮想時計。発話速度は MS_PER_CHAR、リクエスト遅延は実測値(キャッシュ時は初回の実測値)。
import { parseArgs } from "node:util";
import { CONFIG } from "./config.ts";
import { MENU, MENU_BY_ID, norm } from "./menu.ts";
import { costUSD, estimate as estimateFull } from "./estimate.ts";
import { estimateDecomp } from "./decomp.ts";
const estimate = process.env.ESTIMATOR === "decomp" ? estimateDecomp : estimateFull;
import { envFromProcess } from "./jev.ts";
import { loadDotenv } from "./env.ts";
import { loadCases, lastMentionEnd, pct, fmt, type Case } from "./eval-common.ts";
import { RequestScheduler, Stabilizer } from "../public/pipeline.js";

loadDotenv();
const { values: a } = parseArgs({
  options: {
    mock: { type: "boolean" }, openrouter: { type: "boolean" }, direct: { type: "boolean" },
    model: { type: "string" }, "base-url": { type: "string" },
    words: { type: "string", default: "2" }, "ms-per-char": { type: "string", default: "140" },
    "no-cache": { type: "boolean" }, only: { type: "string" }, concurrency: { type: "string", default: "3" },
    verbose: { type: "boolean", short: "v" }, split: { type: "string", default: "all" },
  },
});
const env = envFromProcess({
  ...(a.mock ? { mock: true } : {}),
  ...(a.openrouter ? { baseURL: "https://openrouter.ai/api" } : {}),
  ...(a.direct ? { baseURL: undefined } : {}),
  ...(a["base-url"] ? { baseURL: a["base-url"] } : {}),
  ...(a.model ? { model: a.model } : {}),
});
const MS_PER_CHAR = Number(a["ms-per-char"]);
const WORDS = Number(a.words);

/** 数語ずつ伸びる発話ステップ（仮想時刻つき） */
function makeSteps(u: string) {
  const seg = [...new Intl.Segmenter("ja", { granularity: "word" }).segment(u)].map((s) => s.segment);
  const steps: { t: number; text: string; len: number }[] = [];
  let text = "", t = 600; // 発話開始まで少し待つ
  for (let i = 0; i < seg.length; i += WORDS) {
    const chunk = seg.slice(i, i + WORDS).join("");
    text += chunk; t += chunk.length * MS_PER_CHAR;
    steps.push({ t, text, len: text.length });
  }
  return steps;
}

interface CaseResult {
  c: Case; finalList: Map<string, number>; ok: boolean; ghosts: string[]; ghostEvents: { id: string; t: number; text: string }[];
  lags: { id: string; ms: number; words: number }[]; unshown: string[]; latencies: number[]; tokens: number; cost: number; requests: number;
  wrong: string[];
}

async function runCase(c: Case): Promise<CaseResult> {
  const steps = makeSteps(c.utterance);
  const sched = new RequestScheduler(CONFIG), stab = new Stabilizer(CONFIG);
  const arrivals: { t: number; seq: number; res: Awaited<ReturnType<typeof estimate>>; text: string }[] = [];
  const snaps: { t: number; list: Map<string, number>; text: string }[] = [];
  const latencies: number[] = [];
  let tokens = 0, cost = 0, requests = 0, k = 0, now = 0, settle = 0;
  const lastT = steps[steps.length - 1].t;

  const pollAt = async (t: number) => {
    for (;;) {
      const r = sched.poll(t);
      if (!r) return;
      const res = await estimate(r.text, env, { cache: !a["no-cache"] });
      requests++; tokens += res.usage.input_tokens; cost += costUSD(res.usage); latencies.push(res.latencyMs);
      arrivals.push({ t: t + res.latencyMs, seq: r.seq, res, text: r.text });
    }
  };
  for (;;) {
    const nextStep = k < steps.length ? steps[k].t : Infinity;
    const nextArr = arrivals.length ? Math.min(...arrivals.map((x) => x.t)) : Infinity;
    const wake = sched.nextWake() ?? Infinity;
    let t = Math.min(nextStep, nextArr, wake);
    if (t === Infinity) {
      // 完全に静止。確定待ちがあれば同じ状態を再送（本番の settle 相当）
      if (stab.hasPending && settle < 3) { settle++; t = Math.max(now, lastT + CONFIG.SETTLE_MS * settle); now = t; sched.offerForce(steps[steps.length - 1].text); await pollAt(now); continue; }
      break;
    }
    now = t;
    while (k < steps.length && steps[k].t <= now) { sched.offer(steps[k].text); k++; }
    for (const arr of arrivals.filter((x) => x.t <= now).sort((x, y) => x.t - y.t)) {
      arrivals.splice(arrivals.indexOf(arr), 1);
      if (!sched.complete(arr.seq)) continue; // 古い応答は破棄
      stab.apply(arr.res.items);
      snaps.push({ t: arr.t, list: new Map(stab.list().map((d) => [d.id, d.qty])), text: arr.text });
    }
    await pollAt(now);
  }

  const finalList = snaps.length ? snaps[snaps.length - 1].list : new Map<string, number>();
  const exp = new Map(c.expected.map((e) => [e.id, e.qty]));
  const wrong: string[] = [];
  for (const [id, q] of exp) if (finalList.get(id) !== q) wrong.push(`${id}: 期待${q} 実際${finalList.get(id) ?? "なし"}`);
  for (const [id, q] of finalList) if (!exp.has(id)) wrong.push(`${id}: 余計に表示(x${q})`);
  const ghostEvents: CaseResult["ghostEvents"] = [], ghostSet = new Set<string>();
  for (const s of snaps) for (const id of s.list.keys()) if (!exp.has(id) && !ghostSet.has(id)) { ghostSet.add(id); ghostEvents.push({ id, t: s.t, text: s.text }); }
  const lags: CaseResult["lags"] = [], unshown: string[] = [];
  for (const [id] of exp) {
    const end = lastMentionEnd(c.utterance, id);
    const shownSnap = snaps.find((s) => s.list.has(id) && exp.get(id) === s.list.get(id));
    if (!shownSnap) { unshown.push(id); continue; }
    if (end < 0) continue; // 別名に無い(ASR揺れ)ので遅延は測れない
    const si = steps.findIndex((s) => s.len >= end);
    const tm = steps[si].t;
    const shownStep = steps.findIndex((s) => s.t >= shownSnap.t);
    lags.push({ id, ms: Math.max(0, shownSnap.t - tm), words: Math.max(0, (shownStep < 0 ? steps.length : shownStep) - si) * WORDS });
  }
  return { c, finalList, ok: wrong.length === 0, ghosts: [...ghostSet], ghostEvents, lags, unshown, latencies, tokens, cost, requests, wrong };
}


const cases = loadCases(a.only, a.split as any);
console.log(env.mock ? "*** MOCK モード: 擬似 Jev による配線確認。数値は精度の指標になりません ***" : `model=${env.model} base=${env.baseURL ?? "https://api.typesafe.ai"}`);
console.log(`ケース数=${cases.length} 品目数=${MENU.length} step=${WORDS}語 発話速度=${MS_PER_CHAR}ms/字 cache=${a["no-cache"] ? "off" : "on"}\n`);

const results: CaseResult[] = new Array(cases.length);
let next = 0;
await Promise.all(Array.from({ length: Number(a.concurrency) }, async () => {
  while (next < cases.length) { const i = next++; results[i] = await runCase(cases[i]); if (a.verbose) console.log(`${results[i].ok ? "OK  " : "FAIL"} ${cases[i].id}`); }
}));

const okN = results.filter((r) => r.ok).length;
const ghostAvg = results.reduce((s, r) => s + r.ghosts.length, 0) / results.length;
const allLags = results.flatMap((r) => r.lags);
const allLat = results.flatMap((r) => r.latencies);
const costAvg = results.reduce((s, r) => s + r.cost, 0) / results.length;
const tokAvg = results.reduce((s, r) => s + r.tokens, 0) / results.length;
const mark = (ok: boolean) => (ok ? "PASS" : "MISS");

console.log("== カテゴリ別 正解率 ==");
for (const cat of [...new Set(cases.map((c) => c.category))]) {
  const rs = results.filter((r) => r.c.category === cat);
  console.log(`  ${cat.padEnd(12)} ${rs.filter((r) => r.ok).length}/${rs.length}`);
}
console.log("\n== 指標 ==");
console.log(`最終完全一致率      ${fmt((okN / results.length) * 100, 1)}% (${okN}/${results.length})  目標>=90%  ${mark(okN / results.length >= 0.9)}`);
console.log(`ゴースト注文/発話   ${fmt(ghostAvg, 2)}  目標<=0.2  ${mark(ghostAvg <= 0.2)}`);
console.log(`反映遅延 中央値     ${fmt(pct(allLags.map((l) => l.ms), 50))}ms / ${fmt(pct(allLags.map((l) => l.words), 50))}語  目標<=500ms  ${mark(pct(allLags.map((l) => l.ms), 50) <= 500)}  (n=${allLags.length})`);
console.log(`リクエスト遅延 p50/p95  ${fmt(pct(allLat, 50))}ms / ${fmt(pct(allLat, 95))}ms  目標p50<=300ms  ${mark(pct(allLat, 50) <= 300)}  (n=${allLat.length}${env.mock ? ", モック擬似遅延" : ""})`);
console.log(`1注文あたり         ${fmt(tokAvg)} input tokens, $${costAvg.toFixed(5)} (リクエスト平均 ${fmt(results.reduce((s, r) => s + r.requests, 0) / results.length, 1)}回)`);

const fails = results.filter((r) => !r.ok);
if (fails.length) {
  console.log("\n== 失敗 ==");
  for (const r of fails) {
    console.log(`- [${r.c.id}] ${r.c.utterance}`);
    for (const w of r.wrong) console.log(`    ${w}`);
  }
}
const ghosty = results.filter((r) => r.ghostEvents.length);
if (ghosty.length) {
  console.log("\n== ゴースト（途中で出て期待に無い品目） ==");
  for (const r of ghosty) for (const g of r.ghostEvents) console.log(`- [${r.c.id}] ${g.id} が t=${Math.round(g.t)}ms に表示 (発話途中: 「${g.text}」)`);
}
const unsh = results.filter((r) => r.unshown.length);
if (unsh.length) {
  console.log("\n== 期待品目が(正しい個数で)一度も表示されなかった ==");
  for (const r of unsh) console.log(`- [${r.c.id}] ${r.unshown.join(", ")}`);
}
