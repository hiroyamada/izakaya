// @ts-check
// 日本語の語数カウント（ブラウザと eval で共用）。Intl.Segmenter の isWordLike を数える。
const seg = new Intl.Segmenter("ja", { granularity: "word" });

/** @param {string} text */
export function wordCount(text) {
  let n = 0;
  for (const s of seg.segment(text)) if (s.isWordLike) n++;
  return n;
}

/** 句読点/空白を除き、フィラー(あー/えー/えっと/あ/ん…)だけなら true。空も true。 */
const FILLER = /^(?:あ+ー*|え+ー*|えっと+ー*|えーっと|えと|ん+ー*|うーん|うん|あの+ー*|まあ|ええと|そのー*|ええ)+$/;
/** @param {string} text */
export function isFillerOnly(text) {
  const t = text.replace(/[\s、。，．,.…！!？?・ー~〜]/g, "");
  return t === "" || FILLER.test(text.replace(/[\s、。，．,.…！!？?・]/g, ""));
}

/** @param {string} text */
export function segmentWords(text) {
  return [...seg.segment(text)].map((s) => ({ text: s.segment, wordLike: !!s.isWordLike }));
}

/** 各単語(wordlike)の終端オフセット。直後の句読点/空白は前の単語に含める。 */
/** @param {string} text @returns {number[]} */
export function wordEnds(text) {
  /** @type {number[]} */ const ends = [];
  for (const s of seg.segment(text)) {
    const end = s.index + s.segment.length;
    if (s.isWordLike) ends.push(end);
    else if (ends.length) ends[ends.length - 1] = end;
  }
  return ends;
}

/** 助詞など（直前の短い仮名片と結合しない） */
const PART = new Set(["と", "を", "で", "は", "が", "に", "も", "の", "や", "へ", "か", "ね", "よ", "な", "て", "た", "し"]);
const HIRA = /^[\u3041-\u3096ー]+$/;
/**
 * 「文節に近い」区切りの終端オフセット。ICU の語分割は「唐|揚げ」「くだ|さい」「2|つ」のように細かすぎるため、
 * 直前が漢字1字 / 助詞でない2字以下の仮名 / 数字 のときに次の断片を結合する。目印(案B)と接頭辞(案C)で使う。
 * @param {string} text @returns {number[]}
 */
export function chunkEnds(text) {
  /** @type {{text:string,end:number,wend:number}[]} */ const out = [];
  for (const s of seg.segment(text)) {
    const end = s.index + s.segment.length;
    if (!s.isWordLike) { if (out.length) out[out.length - 1].end = end; continue; }
    const prev = out[out.length - 1];
    const adj = prev && prev.wend === s.index; // 間に句読点/空白が無い
    const t = s.segment;
    const merge = adj && (
      (prev.text.length === 1 && /[\u4e00-\u9fff]/.test(prev.text) && /^[\u3041-\u3096\u4e00-\u9fff]/.test(t)) ||
      (HIRA.test(prev.text) && prev.text.length === 2 && !PART.has(prev.text) && HIRA.test(t) && !PART.has(t)) ||
      (/^[0-9０-９]+$/.test(prev.text) && /^(つ|個|杯|本|人前|枚|皿)$/.test(t)) ||
      (t === "っ" && HIRA.test(prev.text)));
    if (merge) { prev.text += t; prev.end = end; prev.wend = end; } else out.push({ text: t, end, wend: end });
  }
  return out.map((o) => o.end);
}

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
/** 最初の M 語の直後に ①②… の目印を挿入。ends[i] は i+1 番目の目印の位置(元の文字列内)。
 * @param {string} tail @param {number} M */
export function markText(tail, M) {
  const ends = chunkEnds(tail);
  let out = "", prev = 0;
  for (let i = 0; i < Math.min(M, ends.length, CIRCLED.length); i++) { out += tail.slice(prev, ends[i]) + CIRCLED[i]; prev = ends[i]; }
  return { marked: out + tail.slice(prev), ends };
}
export { CIRCLED };

/** 訂正の合図（フィラーではない。破棄しない） */
export const CORRECTION_CUE = /いや|ごめん|やっぱ|じゃなくて|違う|ちがう|訂正|間違|あ[、,]\s*\S/;
