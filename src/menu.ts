import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { loadDotenv } from "./env.ts";

export interface MenuItem { id: string; name: string; category: string; aliases: string[]; description: string }

loadDotenv(); // MENU_FILE を .env からも読めるように（値は表示しない）
// MENU_FILE 未指定なら data/menu_full.json（全品 103）。小メニュー（14品・評価の基線）は MENU_FILE=data/menu.json
const path = process.env.MENU_FILE ? resolve(process.env.MENU_FILE) : fileURLToPath(new URL("../data/menu_full.json", import.meta.url));
export const MENU: MenuItem[] = JSON.parse(readFileSync(path, "utf8"));
export const MENU_BY_ID = new Map(MENU.map((m) => [m.id, m]));

/** 比較用の正規化: 全角→半角, カタカナ→ひらがな, 空白/句読点除去 */
export function norm(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s、。，．,.…！!？?・「」『』（）()]/g, "")
    .toLowerCase();
}

/** 発話中での品目の初出位置（並び順の目安）。見つからなければ Infinity。別名は正規化後の部分一致。 */
export function firstMention(text: string, item: MenuItem): number {
  const t = norm(text);
  let best = Infinity;
  for (const a of [item.name.replace(/[（(].*?[）)]/g, ""), ...item.aliases]) {
    const k = norm(a);
    if (!k) continue;
    const i = t.indexOf(k);
    if (i >= 0 && i < best) best = i;
  }
  return best;
}
