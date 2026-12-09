// eval (full / ops) 共通ヘルパー
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { MENU_BY_ID, norm } from "./menu.ts";

export interface Case { id: string; category: string; utterance: string; expected: { id: string; qty: number }[] }

export type Split = "dev" | "holdout" | "all";
export function loadCases(only?: string, split: Split = "all"): Case[] {
  const cases: Case[] = JSON.parse(readFileSync("data/test_utterances.json", "utf8"));
  const haveAudio = new Set(cases.map((c) => (c as any).audio).filter(Boolean));
  const dir = "data/test_audio";
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      const d = JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
      if (!d.transcript || haveAudio.has(f.replace(/\.json$/, ""))) continue; // 文字起こし未記入 or 既に登録済み
      cases.push({ id: d.id, category: "real_audio", utterance: d.transcript, expected: d.expected });
    }
  }
  const hold = new Set<string>(JSON.parse(readFileSync("data/holdout.json", "utf8")).ids);
  const bySplit = split === "all" ? cases : cases.filter((c) => (split === "holdout") === hold.has(c.id));
  return only ? bySplit.filter((c) => c.id.includes(only) || c.category === only) : bySplit;
}

/** 発話(生文字列)中で品目の最後の言及が終わる位置（rawのindex）。見つからなければ -1 */
export function lastMentionEnd(u: string, id: string): number {
  const item = MENU_BY_ID.get(id)!;
  let nu = "", map: number[] = [];
  [...u].forEach((ch, i) => { const n = norm(ch); for (const c of n) { nu += c; map.push(i + ch.length); } });
  let best = -1;
  for (const k of [item.name.replace(/[（(].*?[）)]/g, ""), ...item.aliases].map(norm)) {
    if (!k) continue;
    const i = nu.lastIndexOf(k);
    if (i >= 0) best = Math.max(best, map[i + k.length - 1]);
  }
  return best;
}

export const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
export const fmt = (x: number, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : "n/a");
