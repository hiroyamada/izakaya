// cart モードの選択肢を、全メニューではなく「この発話に関係しそうな品目」だけに絞る（トークン・遅延・精度のため）。
// 順: 名前の一致 > 別名の一致 > かな読みの曖昧一致（ASR の聞き間違い） >（常に）今のカート。たれ/塩の兄弟も足す。
import { MENU, type MenuItem } from "./menu.ts";
import { CONFIG } from "./config.ts";

const SMALL: Record<string, string> = { ぁ: "あ", ぃ: "い", ぅ: "う", ぇ: "え", ぉ: "お", っ: "つ", ゃ: "や", ゅ: "ゆ", ょ: "よ", ゎ: "わ" };
/** 比較用の正規化: 全角/半角統一(NFKC)、カタカナ→ひらがな、小書き仮名→大きい仮名、長音「ー」除去、（）部分と空白・句読点の除去 */
export function normK(s: string): string {
  return s.normalize("NFKC").replace(/[（(].*?[）)]/g, "")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[ぁぃぅぇぉっゃゅょゎ]/g, (c) => SMALL[c]!)
    .replace(/ー/g, "").replace(/[\s、。，．,.…！!？?・「」『』]/g, "").toLowerCase();
}

/** 最長共通部分文字列の長さ */
function lcs(a: string, b: string): number {
  let best = 0, prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) if (a[i - 1] === b[j - 1]) { cur[j] = prev[j - 1]! + 1; if (cur[j]! > best) best = cur[j]!; }
    prev = cur;
  }
  return best;
}

// 発話に「品名らしい語」が残っているか見るための除去対象（個数・助数詞・つなぎ・訂正の言い回し）。比較は normK 済みの文字列同士
const NOISE_WORDS = ["ひとつ", "ふたつ", "みっつ", "よっつ", "いつつ", "むっつ", "ななつ", "やっつ", "ここのつ", "とお", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "つ", "個", "こ", "本", "ほん", "杯", "はい", "皿", "さら", "人前", "にんまえ", "人", "ひとり", "枚", "まい",
  "えーと", "えっと", "えー", "あー", "あのー", "あの", "あっ", "あと", "やっぱり", "やっぱ", "やっぱし", "ください", "下さい", "お願い", "おねがい", "お願いします", "おねがいします", "です", "ます", "ごめん", "ごめんなさい", "いや", "ちょっと", "もう", "追加", "変更", "キャンセル", "やめて", "やめ", "なし", "取り消し", "にして", "して", "それ", "これ", "じゃあ", "では", "まあ", "一旦", "いったん", "一応", "とりあえず", "以上",
  "で", "を", "と", "は", "も", "が", "に", "か", "ね", "よ", "な", "の", "て", "た", "い", "う", "る", "し", "ま", "す"];
const NOISE = new RegExp([...new Set(NOISE_WORDS.map(normK).filter(Boolean))].sort((a, b) => b.length - a.length).join("|"), "g");
function hasUnmatchedWord(nt: string): boolean {
  return nt.replace(/[0-9]+/g, "").replace(NOISE, "").replace(NOISE, "").length >= 2;
}

const sibling = (id: string): string | null => { const m = id.match(/^(.*)_(tare|shio)$/); return m ? `${m[1]}_${m[2] === "tare" ? "shio" : "tare"}` : null; };

export interface Cands { ids: string[]; reason: Record<string, "name" | "alias" | "fuzzy" | "sibling" | "cart" | "fallback">; mode: "filtered" | "cart-only" | "full" }

/** 質問の選択肢にする品目id。cart の品目は必ず含む。 */
export function candidateIds(cart: [string, number][], text: string, menu: MenuItem[] = MENU, cap = CONFIG.CART_CAND_MAX): Cands {
  const nt = normK(text), cartIds = cart.map(([id]) => id);
  const score = new Map<string, { pri: number; s: number; why: "name" | "alias" | "fuzzy" }>();
  const put = (id: string, pri: number, s: number, why: "name" | "alias" | "fuzzy") => { const o = score.get(id); if (!o || pri > o.pri || (pri === o.pri && s > o.s)) score.set(id, { pri, s, why }); };
  for (const m of menu) {
    const nameKey = normK(m.name);
    if (nameKey && nt.includes(nameKey)) put(m.id, 3, nameKey.length, "name");
    for (const a of m.aliases) {
      const k = normK(a);
      if (!k) continue;
      if (nt.includes(k)) put(m.id, k === nameKey ? 3 : 2, k.length, k === nameKey ? "name" : "alias");
      else if (k.length >= 3 && /^[ぁ-ん]+$/.test(k)) { // かな読み同士の曖昧一致（「レモンサレー」≒「レモンサワー」）
        const l = lcs(nt, k);
        if (l >= 3 && l >= Math.ceil(k.length / 2)) put(m.id, 1, l / k.length, "fuzzy");
      }
    }
    if (/^[ぁ-ん]+$/.test(nameKey) && nameKey.length >= 3 && !score.has(m.id)) { const l = lcs(nt, nameKey); if (l >= 3 && l >= Math.ceil(nameKey.length / 2)) put(m.id, 1, l / nameKey.length, "fuzzy"); }
  }
  const reason: Cands["reason"] = {};
  const ranked = [...score].sort((a, b) => b[1].pri - a[1].pri || b[1].s - a[1].s).map(([id, v]) => { reason[id] = v.why; return id; });
  let mode: Cands["mode"] = "filtered";
  let ids: string[];
  if (!ranked.length) {
    if (hasUnmatchedWord(nt)) { mode = "full"; ids = menu.map((m) => m.id); for (const id of ids) reason[id] = "fallback"; return { ids, reason, mode }; }
    mode = "cart-only"; ids = [];
  } else ids = ranked;
  const inMenu = (id: string) => menu.some((m) => m.id === id);
  const out: string[] = [];
  const add = (id: string, why: Cands["reason"][string]) => { if (!out.includes(id) && inMenu(id)) { out.push(id); reason[id] ??= why; } };
  for (const id of ids.slice(0, Math.max(6, cap - cartIds.length))) add(id, reason[id] ?? "alias");
  for (const id of [...out]) { const sb = sibling(id); if (sb) add(sb, "sibling"); }
  for (const id of cartIds) add(id, "cart");
  // 選択肢が none だけにならないよう、候補が空ならありがちな品目を足す（回答は none になる想定）
  if (!out.length) for (const m of menu.slice(0, 3)) add(m.id, "fallback");
  return { ids: menu.map((m) => m.id).filter((id) => out.includes(id)), reason, mode };
}
