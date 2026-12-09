// ESTIMATOR=cart: 今の注文 + 処理済み発話 + 新しい発話(1セグメント)。質問は新しい発話だけについて。算術はコード側。
import { choice, type Questions } from "@typesafe-ai/sdk";
import { MENU, MENU_BY_ID, firstMention, type MenuItem } from "./menu.ts";
import { runSystemOne, type JevEnv } from "./jev.ts";
import type { CartAnswers, NewAns } from "../public/cart.js";
import { CONFIG } from "./config.ts";
import { candidateIds } from "./candidates.ts";

export function buildCartState(cart: [string, number][], processed: string, text: string): string {
  const order = cart.length ? cart.map(([id, q]) => `${MENU_BY_ID.get(id)?.name ?? id}×${q}`).join("、") : "なし";
  // 新しい発話を先頭に置く。処理済み発話と今の注文は「参考」（そこにある数や品目を新しい発話の答えに使わない）
  return `新しい発話（未処理）：「${text}」\n（参考。ここの数は使わない）これまでの発話（処理済み）：「${processed}」\n（参考）今の注文：${order}`;
}

const item = (m: MenuItem) => (m.aliases.length ? `${m.name}（別名：${m.aliases.slice(0, 5).join("、")}）` : m.name);
function itemCrit(menu: MenuItem[], none: string): Record<string, string> {
  const c: Record<string, string> = {};
  for (const m of menu) c[m.id] = item(m);
  c.none = none;
  return c;
}
const qtyCrit = (): Record<string, string> => ({
  none: "個数の言葉がない（品名だけ）",
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [String(i + 1), `${i + 1}（${i + 1}個・${i + 1}つ・${i + 1}本・${i + 1}杯・${i + 1}皿・${i + 1}人前）`])),
});
/** qty 質問の共通の注意: 新しい発話の中の、その品名のすぐ後ろの数だけ。かな数詞・助数詞も数える */
const QTY_NOTE = "数えるのは「新しい発話」の中で、その品名のすぐ後ろ（または直前）に言われた数だけ。これまでの発話や今の注文にある数は使わない。「ふたつ」「よんほん」「3本」「1杯」などのかな数詞・助数詞（個・つ・本・杯・皿・人前）も数とみなす。数の言葉がなければ「個数の言葉がない」。";

const FLAVOR_NOTE = "「塩」「たれ」だけが単独で言われ品名がないときは、直前に出た品目（この発話の中で直前に言われた品目。無ければ今の注文の最後の品目）の塩／たれ版のこと。例:「つくねのたれを1個と塩を1個」→ つくね（たれ）と つくね（塩）、「もも塩2本とたれ1本」→ もも貴族焼（塩）と もも貴族焼（たれ）。ただし「やっぱ」「やっぱり」「じゃなくて」「〜に変更」「〜にして」「〜でお願い」などの訂正の言い方に続く塩／たれだけの発話は、新しい注文ではなく訂正（置換）なので、ここでは「なし」とする。";

/** 訂正の対象にできる品目: 今の注文にある品 + 新しい発話の中で名前が出てきた品 */
export function fixTargets(cart: [string, number][], text: string, menu: MenuItem[] = MENU): MenuItem[] {
  const ids = new Set(cart.map(([id]) => id));
  for (const m of menu) if (firstMention(text, m) >= 0) ids.add(m.id);
  return menu.filter((m) => ids.has(m.id));
}

/** 質問に出す品目: 大きいメニューでは発話に関係する候補だけ（src/candidates.ts）。小さいメニューは全品 */
export function cartMenu(cart: [string, number][], text: string, menu: MenuItem[] = MENU): { menu: MenuItem[]; ids: string[]; mode: string } {
  if (!CONFIG.CART_CAND_ABOVE || menu.length <= CONFIG.CART_CAND_ABOVE) return { menu, ids: menu.map((m) => m.id), mode: "all" };
  const c = candidateIds(cart, text, menu);
  const set = new Set(c.ids);
  return { menu: menu.filter((m) => set.has(m.id)), ids: c.ids, mode: c.mode };
}

export function buildCartQuestions(cart: [string, number][], text: string, fullMenu: MenuItem[] = MENU): Questions {
  const menu = cartMenu(cart, text, fullMenu).menu;
  return {
    new1_item: choice("新しい発話で、新たに注文された1品目め（訂正・取消は含めない）。" + FLAVOR_NOTE, itemCrit(menu, "なし（新しい注文はない）")),
    new1_qty: choice("1品目めの個数。" + QTY_NOTE, qtyCrit()),
    new2_item: choice("新しい発話で、新たに注文された2品目め（1品目めとは異なる品目。訂正・取消は含めない）。" + FLAVOR_NOTE, itemCrit(menu, "なし（2品目めはない）")),
    new2_qty: choice("2品目めの個数。" + QTY_NOTE + "1品目めの個数ではない。", qtyCrit()),
    new3_item: choice("新しい発話で、新たに注文された3品目め（1・2品目めとは異なる品目。訂正・取消は含めない）。" + FLAVOR_NOTE, itemCrit(menu, "なし（3品目めはない）")),
    new3_qty: choice("3品目めの個数。" + QTY_NOTE + "1・2品目めの個数ではない。", qtyCrit()),
    fix_kind: choice("新しい発話は、すでにある注文を変える言い方（言い直し・取消・「AをBに変更」など）をしているか。新しい品目をふつうに注文しているだけなら「変えていない」。「4本で」「3つにして」のように品名がなく数だけを言っている場合は、直前の品目の個数を変えている（個数変更）。「やっぱ」「やっぱり」「じゃなくて」「〜に変更」「〜にして」「〜でお願い」などの訂正の合図のあとに、新しい個数なしで別の味（塩↔たれ）や別の品目だけが言われたら、直前の該当品目の置換（例: 「もも塩」のあとの「やっぱたれで」は もも（塩）→もも（たれ）の置換）", {
      none: "変えていない", qty: "個数変更（言い直し・訂正。品名なしの数だけの発話も含む）", cancel: "取消（なしにする・やめる）", swap: "置換（「AをBに変更」「AじゃなくてB」のように明示的にAをBに替える。単にBを追加注文しただけは当てはまらない）",
    }),
    fix_target: choice("変える対象の品目。置換（「AをBに変更」「AじゃなくてB」）ならA（替える前・減らす側）で、替え先のBではない。品名が言われていない場合は、今の注文の最後の品目", itemCrit(menu.length < fullMenu.length ? menu : fixTargets(cart, text, menu), "なし")),
    fix_qty: choice("個数変更なら変更後の個数、取消・置換ならその数", qtyCrit()),
    swap_to: choice("置換なら、替えた先の品目", itemCrit(menu, "なし（置換ではない）")),
  };
}

export interface CartEstimate { candidates: string[]; candMode: string; ans: CartAnswers; usage: { input_tokens: number; cost?: number }; latencyMs: number; cached: boolean; model: string; mock: boolean }

export async function estimateCart(cart: [string, number][], processed: string, text: string, env: JevEnv, opts: { cache?: boolean } = {}): Promise<CartEstimate> {
  const cm = cartMenu(cart, text);
  const res = await runSystemOne(buildCartState(cart, processed, text), buildCartQuestions(cart, text), env, opts);
  const g = (k: string) => { const a = res.answers[k]; const c = String(a?.choice ?? "none"); return { c, p: a?.probabilities?.[c] ?? 0 }; };
  const nw = (i: 1 | 2 | 3): NewAns => { const it = g(`new${i}_item`), q = g(`new${i}_qty`); return { item: it.c, p: it.p, qty: q.c, qp: q.p }; };
  const k = g("fix_kind"), t = g("fix_target"), q = g("fix_qty"), to = g("swap_to");
  return {
    candidates: cm.ids, candMode: cm.mode,
    ans: { new1: nw(1), new2: nw(2), new3: nw(3), fix: { kind: k.c, kp: k.p, target: t.c, tp: t.p, qty: q.c, qp: q.p, to: to.c, top: to.p } },
    usage: { input_tokens: res.usage.input_tokens ?? 0, ...(typeof res.usage.cost === "number" ? { cost: res.usage.cost } : {}) },
    latencyMs: res.latencyMs, cached: res.cached, model: res.model, mock: env.mock,
  };
}
