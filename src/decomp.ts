// ESTIMATOR=decomp: 全文を状態にしたまま、品目ごとの個数を first/fixed/added/swapped/cancel に分解して問う。
import { choice, noul, type Questions } from "@typesafe-ai/sdk";
import { CONFIG } from "./config.ts";
import { MENU, firstMention, type MenuItem } from "./menu.ts";
import { runSystemOne, type JevEnv, type JevResult } from "./jev.ts";
import { buildState, type EstimateResult, type ItemDetail } from "./estimate.ts";

export const NONE = "none"; // fixed: 言い直していない
const aliasText = (m: MenuItem) => (m.aliases.length ? `（別名：${m.aliases.slice(0, 6).join("、")}）` : "");
const nums = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

export function buildDecompQuestions(menu: MenuItem[] = MENU): Questions {
  const qs: Questions = {};
  const N = CONFIG.MAX_QTY;
  for (const m of menu) {
    const nm = `${m.name}${aliasText(m)}`;
    const SMALL = 3;
    const mk = (zero: string, from: number, label: (n: string) => string, max: number = N) => {
      const c: Record<string, string> = {};
      if (from === 0) c["0"] = zero;
      for (const n of nums(Math.max(from, 1), max)) c[n] = label(n);
      return c;
    };
    qs[`men_${m.id}`] = noul(`客は${nm}を注文の対象として口にしている`);
    qs[`first_${m.id}`] = choice(
      `客が最初に${nm}を注文したときに言った個数。個数を言わずに品名だけなら1。「AをBに変更」のBが${m.name}のときも、新しく頼んだ${m.name}の個数をここに数える`,
      { "0": `${m.name}は言っていない`, ...mk("", 1, (n) => `${m.name}を${n}個`) },
    );
    qs[`fixed_${m.id}`] = choice(
      `客が「いや」「ごめん」「じゃなくて」などで${nm}の個数を訂正した場合の、訂正後の個数。「もう1個」のような追加は訂正ではない。訂正していなければ「言い直していない」`,
      { [NONE]: "言い直していない", ...mk("", 1, (n) => `訂正して${n}個`) },
    );
    qs[`added_${m.id}`] = choice(
      `最初の注文とは別に、後から「もう1個」「あと1個追加」のように足した${m.name}の個数。最初に頼んだ個数や言い直した個数は含めない。足していなければ0`,
      mk("足していない", 0, (n) => `後から${n}個足した`, SMALL),
    );
    qs[`swapped_${m.id}`] = choice(
      `「AをBに変更」「AじゃなくてB」のAにあたる側（やめて別の品に替える側）の${m.name}の個数。替え先のBの側は0。替えていなければ0`,
      mk("替えていない", 0, (n) => `${n}個を別の品に替えた`, SMALL),
    );
    qs[`cancel_${m.id}`] = noul(`客は最終的に${m.name}を全部取り消して、1個も頼んでいない（一部を減らしただけの場合は当てはまらない）`);
  }
  return qs;
}

export interface DecompIn {
  men: number; cancel: number;
  first: { choice: string; p: number }; fixed: { choice: string; p: number };
  added: number; swapped: number;
}
export interface DecompT { men: number; cancel: number; q: number }
export const decompT = (): DecompT => ({
  men: Number(process.env.DECOMP_T_MEN ?? CONFIG.DECOMP_MEN_MIN),
  cancel: Number(process.env.DECOMP_T_CANCEL ?? CONFIG.DECOMP_CANCEL_MIN),
  q: Number(process.env.DECOMP_T_Q ?? CONFIG.DECOMP_Q_MIN),
});

/** 1品目の合成。qty = (fixed ?? first) + added - swapped（0未満は0）。成立判定は base を決めた質問の確率。 */
export function combine(x: DecompIn, t: DecompT = decompT()): { qty: number; prob: number; positive: boolean; base: number } {
  const hasFixed = x.fixed.choice !== NONE;
  const baseQ = hasFixed ? x.fixed : x.first;
  const base = Number(baseQ.choice) || 0;
  const qty = Math.max(0, base + x.added - x.swapped);
  const out = x.men < t.men || x.cancel >= t.cancel ? 0 : qty;
  return { qty: out, prob: baseQ.p, positive: out > 0 && baseQ.p >= t.q, base };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const pick = (a: JevResult["answers"][string] | undefined) => ({ choice: String(a?.choice ?? "0"), p: a?.probabilities?.[String(a?.choice)] ?? 0 });

export function decompJudge(transcript: string, res: JevResult, menu: MenuItem[] = MENU): (ItemDetail & { parts: any })[] {
  return menu.map((m) => {
    const g = (k: string) => res.answers[`${k}_${m.id}`];
    const inp: DecompIn = {
      men: g("men")?.noul ?? 0, cancel: g("cancel")?.noul ?? 0,
      first: pick(g("first")), fixed: g("fixed") ? pick(g("fixed")) : { choice: NONE, p: 1 },
      added: Number(g("added")?.choice ?? 0), swapped: Number(g("swapped")?.choice ?? 0),
    };
    const c = combine(inp);
    return {
      id: m.id, name: m.name, men: r3(inp.men), qty: c.qty, qtyProb: r3(c.prob), p0: 0,
      first: firstMention(transcript, m), positive: c.positive,
      parts: { men: r3(inp.men), cancel: r3(inp.cancel), first: [inp.first.choice, r3(inp.first.p)], fixed: [inp.fixed.choice, r3(inp.fixed.p)],
        added: [String(inp.added), r3(g("added")?.probabilities?.[String(inp.added)] ?? 0)], swapped: [String(inp.swapped), r3(g("swapped")?.probabilities?.[String(inp.swapped)] ?? 0)], qty: c.qty },
    };
  });
}

export async function estimateDecomp(transcript: string, env: JevEnv, opts: { cache?: boolean } = {}): Promise<EstimateResult> {
  const res = await runSystemOne(buildState(transcript), buildDecompQuestions(), env, opts);
  return {
    items: decompJudge(transcript, res),
    usage: { input_tokens: res.usage.input_tokens ?? 0, ...(typeof res.usage.cost === "number" ? { cost: res.usage.cost } : {}) },
    latencyMs: res.latencyMs, cached: res.cached, model: res.model, mock: env.mock,
  };
}
