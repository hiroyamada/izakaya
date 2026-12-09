// ★ MOCK: 配線確認専用の偽 Jev。別名の部分一致＋素朴な数詞/取消処理だけ。精度評価には使えない。
import type { Questions } from "@typesafe-ai/sdk";
import { MENU, norm } from "./menu.ts";

const NUM: [RegExp, number][] = [
  [/ひとつ|1つ|1個|1杯|1本|1人前|一つ|一個|一杯|一本|いっこ|いっぱい/, 1],
  [/ふたつ|2つ|2個|2杯|2本|二つ|二個|二杯|二本|にこ|にはい/, 2],
  [/みっつ|3つ|3個|3杯|3本|三つ|三個|三杯|三本|さんこ/, 3],
  [/よっつ|4つ|4個|4杯|4本|四つ|四個|よんこ/, 4],
  [/いつつ|5つ|5個|5杯|5本|五つ|五個|ごこ/, 5],
];
function numbersIn(s: string): number[] {
  const hits: { i: number; n: number }[] = [];
  for (const [re, n] of NUM) {
    const g = new RegExp(re.source, "g");
    for (const m of s.matchAll(g)) hits.push({ i: m.index!, n });
  }
  return hits.sort((a, b) => a.i - b.i).map((h) => h.n);
}

interface Mention { id: string; start: number; end: number }

export function mockEstimate(transcriptRaw: string): Map<string, { qty: number; men: number }> {
  const t = norm(transcriptRaw);
  // 別名候補（長い順）を貪欲に非重複で拾う
  const cands: { id: string; key: string }[] = [];
  for (const m of MENU) {
    for (const a of [m.name.replace(/[（(].*?[）)]/g, ""), ...m.aliases]) {
      const k = norm(a);
      if (k) cands.push({ id: m.id, key: k });
    }
  }
  cands.sort((a, b) => b.key.length - a.key.length);
  const used = new Array<boolean>(t.length).fill(false);
  const mentions: Mention[] = [];
  for (const c of cands) {
    let from = 0;
    for (;;) {
      const i = t.indexOf(c.key, from);
      if (i < 0) break;
      from = i + 1;
      const e = i + c.key.length;
      if (used.slice(i, e).some(Boolean)) continue;
      // 1文字別名は単独語っぽいときだけ（"生" が「生ビール」「生姜」等に誤爆しにくいよう素朴に許容）
      for (let k = i; k < e; k++) used[k] = true;
      mentions.push({ id: c.id, start: i, end: e });
    }
  }
  mentions.sort((a, b) => a.start - b.start);

  const state = new Map<string, { qty: number; men: number }>();
  mentions.forEach((m, idx) => {
    const next = mentions[idx + 1]?.start ?? t.length;
    const tail = t.slice(m.end, next);
    const head = t.slice(Math.max(0, idx ? mentions[idx - 1].end : 0), m.start);
    const cur = state.get(m.id)?.qty ?? 0;
    const nonOrder = /どれくらい|どのくらい|ってどれ|量|辛い|入って|ありますか|なに|何/.test(tail + head);
    if (nonOrder && !/ください|お願い|くれ|頼/.test(tail)) {
      if (!state.has(m.id)) state.set(m.id, { qty: 0, men: 0.15 });
      return;
    }
    if (/なし|いらない|やめ|キャンセル|取り消|取消|やっぱり?なし|いりません|大丈夫/.test(tail)) {
      state.set(m.id, { qty: 0, men: 0.9 });
      return;
    }
    const nums = numbersIn(tail);
    const correcting = /いや|違う|ちがう|じゃなくて|訂正/.test(tail);
    const additive = /もう|追加|あと/.test(head.slice(-6) + tail.slice(0, 4)) && cur > 0;
    let q = nums.length ? (correcting ? nums[nums.length - 1] : nums[0]) : 0;
    if (!nums.length) q = additive ? 1 : Math.max(cur, 1);
    state.set(m.id, { qty: additive ? cur + q : q, men: 0.95 });
  });
  return state;
}

function mockOps(text: string, questions: Questions) {
  const est = mockEstimate(text); // 品目の言及を再利用（個数/取消は下で別途）
  const t = norm(text);
  const mentioned = [...est.keys()].filter((k) => (est.get(k)!.men ?? 0) > 0.5);
  const nums = numbersIn(t);
  const cancel = /なし|いらない|やめ|キャンセル|取り消/.test(t);
  const fix = /いや|ごめん|違う|ちがう|やっぱ/.test(t);
  const swap = /変更|替え|かえ/.test(t) && mentioned.length >= 2;
  let op = "other", complete = 0.1;
  if (mentioned.length || (fix && nums.length)) {
    op = swap ? ("replace" in ((questions.op as any).criteria ?? {}) ? "replace" : "fix") : cancel ? "cancel" : fix ? "fix" : "add";
    complete = /[つ個杯本で]$|ください|お願い|変更で|なしで|して/.test(t) || nums.length ? 0.92 : 0.4;
  }
  const item = swap ? mentioned[mentioned.length - 1] : mentioned[0];
  const from = swap ? mentioned[0] : undefined;
  const mk = (crit: Record<string, string>, pick: string) => {
    const probs: Record<string, number> = {};
    for (const k of Object.keys(crit)) probs[k] = k === pick ? 0.9 : 0.1 / Math.max(1, Object.keys(crit).length - 1);
    return { type: "choice", choice: pick, confidence: 0.9, probabilities: probs };
  };
  const out: Record<string, any> = {
    complete: { type: "noul", noul: complete },
    op: mk((questions.op as any).criteria, op),
    item: mk((questions.item as any).criteria, item ?? "none"),
    qty: mk((questions.qty as any).criteria, nums.length ? String(fix ? nums[nums.length - 1] : nums[0]) : "none"),
  };
  if (questions.from_item) out.from_item = mk((questions.from_item as any).criteria, from ?? "none");
  return out;
}

/** cart モードの擬似回答: 新しい発話から品目を拾って new1..3 に入れるだけ（訂正は none）。配線確認用。 */
function mockCart(state: string, questions: Questions) {
  const text = state.match(/新しい発話（未処理）：「([^」]*)」/)?.[1] ?? "";
  const est = [...mockEstimate(text)].filter(([, v]) => v.qty > 0 && v.men >= 0.5);
  const mk = (crit: any, sel: string) => {
    const probs: Record<string, number> = {};
    for (const k of Object.keys(crit)) probs[k] = k === sel ? 0.92 : 0.08 / Math.max(1, Object.keys(crit).length - 1);
    return { type: "choice", choice: sel, confidence: 0.92, probabilities: probs };
  };
  const out: Record<string, any> = {};
  for (const [id, q] of Object.entries(questions)) {
    const m = /^new(\d)_(item|qty)$/.exec(id);
    const e = m ? est[Number(m[1]) - 1] : undefined;
    const c = (q as any).criteria;
    out[id] = m ? mk(c, m[2] === "item" ? (e ? e[0] : "none") : e ? String(e[1].qty) : "none")
      : mk(c, id === "fix_kind" ? "none" : "none");
  }
  return out;
}

export async function mockSystemOne(state: string, questions: Questions) {
  await new Promise((r) => setTimeout(r, 30 + Math.random() * 30)); // 擬似レイテンシ
  if ("new1_item" in questions) return { answers: mockCart(state, questions), usage: { input_tokens: Math.round(JSON.stringify(questions).length / 1.6 + state.length) } };
  const text = state.match(/「([\s\S]*)」/)?.[1] ?? state;
  if ("complete" in questions && "op" in questions) {
    return { answers: mockOps(text, questions), usage: { input_tokens: Math.round(JSON.stringify(questions).length / 1.6 + state.length) } };
  }
  const est = mockEstimate(text);
  const answers: Record<string, any> = {};
  for (const [id, q] of Object.entries(questions)) {
    const [kind, item] = [id.slice(0, 3), id.slice(4)];
    const e = id.startsWith("men_") || id.startsWith("qty_") ? est.get(item) : undefined;
    if ((q as any).type === "noul") {
      answers[id] = { type: "noul", noul: e ? e.men : 0.02 };
    } else {
      const sel = Math.min(9, e?.qty ?? 0);
      const probs: Record<string, number> = {};
      for (const k of Object.keys((q as any).criteria)) probs[k] = k === String(sel) ? 0.92 : 0.08 / 9;
      answers[id] = { type: "choice", choice: String(sel), confidence: 0.92, probabilities: probs };
    }
  }
  return { answers, usage: { input_tokens: Math.round(JSON.stringify(questions).length / 1.6 + state.length) } };
}
