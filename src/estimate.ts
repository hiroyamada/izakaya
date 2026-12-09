import { choice, noul, type Questions } from "@typesafe-ai/sdk";
import { CONFIG } from "./config.ts";
import { MENU, firstMention, type MenuItem } from "./menu.ts";
import { runSystemOne, type JevEnv, type JevResult } from "./jev.ts";
import type { ItemJudgment } from "../public/pipeline.js";

/** 毎回、発話全体から注文リスト全体を再推定する（差分ではなく状態）。 */
export function buildState(transcript: string): string {
  return `客の発話：「${transcript}」`;
}

function aliasText(m: MenuItem): string {
  return m.aliases.length ? `（別名：${m.aliases.join("、")}）` : "";
}

/** 言い直し・訂正・追加・置換の解釈ルール（qty 質問の instructions に付ける） */
export const QTY_RULES =
  "ルール：" +
  "(1)同じ品目の個数を言い直したら（「2つ、いや3つ」「ごめん、生3つ」）最後に言った個数だけを採用し、足し合わせない。" +
  "(2)「もう1個」「追加で」など明示的な追加のときだけ前の個数に足す。" +
  "(3)「AをBに変更」「Aひとつ、Bに替えて」はAを1つ減らしBを1つ加える。" +
  "(4)数詞は直前の品目にかかる。「ごめん」「あ」の後の数は、その後に続く品名の個数であり、前の品目の個数ではない。" +
  "(5)「〜なしで」「やっぱいい」は0。";

export function buildQuestions(menu: MenuItem[] = MENU): Questions {
  const qs: Questions = {};
  for (const m of menu) {
    const criteria: Record<string, string> = {
      "0": `注文していない、または取り消した（${m.name}）`,
    };
    for (let n = 1; n <= CONFIG.MAX_QTY; n++) {
      criteria[String(n)] = `${m.name}を${n}個。${m.aliases.slice(0, 6).join("、")}とも呼ばれる`;
    }
    qs[`qty_${m.id}`] = choice(
      `この発話全体を踏まえて、客が最終的に注文している${m.name}の個数。${QTY_RULES}`,
      criteria,
    );
    qs[`men_${m.id}`] = noul(`客は${m.name}${aliasText(m)}を注文の対象として口にしている`);
  }
  return qs;
}

export interface ItemDetail extends ItemJudgment {
  /** qty 選択肢ごとの確率（デバッグ用: 0 と選択された値のみ） */
  p0: number;
}
export interface EstimateResult {
  items: ItemDetail[];
  usage: { input_tokens: number; cost?: number };
  latencyMs: number;
  cached: boolean;
  model: string;
  mock: boolean;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

export function judgeAnswers(transcript: string, res: JevResult, menu: MenuItem[] = MENU): ItemDetail[] {
  return menu.map((m) => {
    const q = res.answers[`qty_${m.id}`];
    const n = res.answers[`men_${m.id}`];
    const men = n?.noul ?? 0;
    // 0 以外で最も確率の高い個数を取る（argmax が 0 でも 0以外の最大が閾値超えなら採用しない設計: 選択が 0 なら不成立）
    const sel = Number(q?.choice ?? 0);
    const qtyProb = q?.probabilities?.[String(sel)] ?? 0;
    const positive = men >= CONFIG.MEN_MIN && sel !== 0 && qtyProb >= CONFIG.QTY_MIN_PROB;
    return {
      id: m.id, name: m.name, men: r3(men), qty: sel, qtyProb: r3(qtyProb),
      p0: r3(q?.probabilities?.["0"] ?? 0),
      first: firstMention(transcript, m), positive,
    };
  });
}

export async function estimate(
  transcript: string,
  env: JevEnv,
  opts: { cache?: boolean } = {},
): Promise<EstimateResult> {
  const res = await runSystemOne(buildState(transcript), buildQuestions(), env, opts);
  const cost = res.usage.cost;
  return {
    items: judgeAnswers(transcript, res),
    usage: { input_tokens: res.usage.input_tokens ?? 0, ...(typeof cost === "number" ? { cost } : {}) },
    latencyMs: res.latencyMs,
    cached: res.cached,
    model: res.model,
    mock: env.mock,
  };
}

/** USD。OpenRouter の usage.cost があればそれ、無ければ入力トークン×単価。 */
export function costUSD(u: { input_tokens: number; cost?: number }): number {
  return u.cost ?? (u.input_tokens * CONFIG.PRICE_PER_M_INPUT_USD) / 1e6;
}
