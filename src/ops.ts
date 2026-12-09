import { choice, noul, type Questions } from "@typesafe-ai/sdk";
import { MENU, type MenuItem } from "./menu.ts";
import { runSystemOne, type JevEnv } from "./jev.ts";
import type { OpResult } from "../public/ops.js";
import { markText, CIRCLED } from "../public/words.js";

/** ops モードの state は「断片(tail)だけ」。 */
export const buildOpState = (tail: string) => `客の発話（断片）：「${tail}」`;

const OP_KEYS: Record<string, string> = {
  add: "追加：新しく品目を頼む（「生ふたつ」「枝豆ください」「ハイボールで」）",
  set: "数量変更：すでに頼んだ品目の個数を指定し直す（「唐揚げは3つにして」）",
  cancel: "取消：品目を取り消す・減らす（「唐揚げなしで」「唐揚げ1つなしで」「やっぱいらない」）",
  fix: "直前の訂正：直前に言った内容の言い直し（「あごめん生3つ」「いや3つ」「やっぱ3個で」「あ違う、ハイボール」）",
  other: "その他：雑談・質問・相づちなど、注文の操作ではない",
};
const REPLACE_KEY = "replace：置換（AをBに変更。「生1個レモンサワー変更で」「生をハイボールに替えて」）";

function itemCriteria(menu: MenuItem[]): Record<string, string> {
  const c: Record<string, string> = {};
  for (const m of menu) c[m.id] = `${m.name}${m.aliases.length ? `（別名：${m.aliases.join("、")}）` : ""}`;
  return c;
}

/** complete: 操作が1つ言い終わっているか（言いかけ・途中は否定）。実験用に OPS_COMPLETE_Q で上書き可。 */
const COMPLETE_Q = process.env.OPS_COMPLETE_Q ||
  "この断片は、品目と（必要なら）個数が言い切られた、注文の操作1つとして成立している。「生ふたつ」「枝豆ください」「唐揚げなしで」「いや3つ」は成立。「生ふたつと」「唐揚げを」のように後が続きそうな言いかけや、品目が分からないものは成立しない";

export function buildOpQuestions(menu: MenuItem[] = MENU, replace = false, firstOp = false): Questions {
  const items = itemCriteria(menu);
  const qty: Record<string, string> = { none: "個数の指定なし" };
  for (let n = 1; n <= 10; n++) qty[String(n)] = `${n}個`;
  const opCrit: Record<string, string> = { ...OP_KEYS };
  if (replace) opCrit.replace = REPLACE_KEY.replace(/^replace：/, "置換：");
  const pre = firstOp ? "断片の最初の注文操作について、" : "";
  const qs: Questions = {};
  if (!firstOp) qs.complete = noul(COMPLETE_Q);
  qs.op = choice(`${pre}この断片が表す操作の種類`, opCrit);
  qs.item = choice(`${pre}この断片で操作の対象になっている品目（置換の場合は置換先＝新しい方）`, { ...items, none: "品目の指定なし", other: "メニューにない品目" });
  qs.qty = choice(`${pre}この断片で言われている個数`, qty);
  if (replace) qs.from_item = choice(`${pre}置換の場合の、置換元（減らす側）の品目。置換でなければ指定なし`, { ...items, none: "置換元の指定なし" });
  return qs;
}

export interface OpEstimate extends OpResult {
  latencyMs: number; cached: boolean; model: string; mock: boolean;
  usage: { input_tokens: number; cost?: number };
  /** デバッグ用: 各質問の選択と確率 */
  raw: Record<string, { choice?: string; p?: number; noul?: number }>;
  /** デバッグ用: 質問ごとの上位3確率 */
  top: Record<string, [string, number][]>;
}

export async function estimateOp(tail: string, env: JevEnv, opts: { replace?: boolean; cache?: boolean; menu?: MenuItem[] } = {}): Promise<OpEstimate> {
  const res = await runSystemOne(buildOpState(tail), buildOpQuestions(opts.menu, !!opts.replace), env, { cache: opts.cache });
  const a = res.answers;
  const pick = (k: string) => a[k]?.choice;
  const item = pick("item"), qty = pick("qty"), from = pick("from_item");
  const raw: OpEstimate["raw"] = { complete: { noul: a.complete?.noul } };
  const top: OpEstimate["top"] = {};
  for (const k of ["op", "item", "qty", "from_item"]) if (a[k]) {
    raw[k] = { choice: a[k].choice, p: a[k].probabilities?.[a[k].choice!] };
    top[k] = Object.entries(a[k].probabilities ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([n, v]) => [n, Math.round(v * 1000) / 1000]);
  }
  return {
    complete: a.complete?.noul ?? 0,
    op: (pick("op") ?? "other") as OpResult["op"],
    item: item && item !== "none" && item !== "other" ? item : null,
    qty: qty && qty !== "none" ? Number(qty) : null,
    from: from && from !== "none" ? from : null,
    latencyMs: res.latencyMs, cached: res.cached, model: res.model, mock: env.mock,
    usage: { input_tokens: res.usage.input_tokens ?? 0, ...(typeof res.usage.cost === "number" ? { cost: res.usage.cost } : {}) },
    raw, top,
  };
}

// ---------------- 案B: 目印選択 ----------------
export const MARKERS = Number(process.env.OPS_MARKERS ?? 12);
const MARK_Q = "目印①②…は単語の区切りに付けた番号。最初の注文操作（品目と、必要なら個数などが言い終わった1つの操作）が終わる直後の目印はどれか。操作の言い終わりより前の目印や、次の操作にかかる目印は選ばない";

export function buildOpQuestionsB(tail: string, menu: MenuItem[] = MENU, replace = false): Questions {
  const { ends } = markText(tail, MARKERS);
  const K = Math.min(ends.length, MARKERS);
  const crit: Record<string, string> = {};
  for (let i = 0; i < K; i++) crit[`m${i + 1}`] = `${CIRCLED[i]}の直後で最初の注文操作が終わる`;
  crit.none_yet = "最初の注文操作はまだ言い終わっていない（途中・言いかけ）";
  crit.no_op = "注文操作が含まれていない（雑談・質問・相づちなど）";
  return { end: choice(MARK_Q, crit), ...buildOpQuestions(menu, replace, true) };
}

export interface OpEstimateB extends Omit<OpEstimate, "complete"> {
  mkind: "marker" | "none_yet" | "no_op"; marker: number; mp: number;
}

export async function estimateOpB(tail: string, env: JevEnv, opts: { replace?: boolean; cache?: boolean; menu?: MenuItem[] } = {}): Promise<OpEstimateB> {
  const { marked } = markText(tail, MARKERS);
  const state = `客の発話（単語の区切りに①②…の目印つき）：「${marked}」`;
  const res = await runSystemOne(state, buildOpQuestionsB(tail, opts.menu, !!opts.replace), env, { cache: opts.cache });
  const a = res.answers;
  const ch = a.end?.choice ?? "none_yet";
  const mp = a.end?.probabilities?.[ch] ?? 0;
  const pick = (k: string) => a[k]?.choice;
  const item = pick("item"), qty = pick("qty"), from = pick("from_item");
  const raw: OpEstimate["raw"] = { end: { choice: ch, p: mp } };
  const top: OpEstimate["top"] = {};
  for (const k of ["end", "op", "item", "qty", "from_item"]) if (a[k]) {
    if (k !== "end") raw[k] = { choice: a[k].choice, p: a[k].probabilities?.[a[k].choice!] };
    top[k] = Object.entries(a[k].probabilities ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([n, v]) => [n, Math.round(v * 1000) / 1000]);
  }
  return {
    mkind: /^m\d+$/.test(ch) ? "marker" : (ch as "none_yet" | "no_op"), marker: /^m\d+$/.test(ch) ? Number(ch.slice(1)) : 0, mp,
    op: (pick("op") ?? "other") as OpResult["op"],
    item: item && item !== "none" && item !== "other" ? item : null,
    qty: qty && qty !== "none" ? Number(qty) : null,
    from: from && from !== "none" ? from : null,
    latencyMs: res.latencyMs, cached: res.cached, model: res.model, mock: env.mock,
    usage: { input_tokens: res.usage.input_tokens ?? 0, ...(typeof res.usage.cost === "number" ? { cost: res.usage.cost } : {}) },
    raw, top,
  };
}
