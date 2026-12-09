import { wordCount } from "./words.js";

// ESTIMATOR=cart の純粋ロジック: 回答 → カート更新、セグメントキュー。ブラウザと eval で共有。
/**
 * @typedef {{item:string,p:number,qty:string,qp:number}} NewAns   item: 品目id|"none", qty:"none"|"1".."9"
 * @typedef {{kind:string,kp:number,target:string,tp:number,qty:string,qp:number,to:string,top:number}} FixAns   kind: none|qty|cancel|swap
 * @typedef {{new1:NewAns,new2:NewAns,new3:NewAns,fix:FixAns}} CartAnswers
 * @typedef {{item:number,qty:number,kind:number,target:number,fixqty:number,to:number}} CartT
 */
/** @param {any} C @returns {CartT} */
export const cartT = (C) => ({ item: C.CART_ITEM_MIN, qty: C.CART_QTY_MIN, kind: C.CART_KIND_MIN, target: C.CART_TARGET_MIN, fixqty: C.CART_FIXQTY_MIN, to: C.CART_TO_MIN });

/**
 * 1セグメントの回答をカートに適用する（純粋: 入力を変更しない）。
 * 順序: 新規品目の追加 → 訂正（個数変更/取消/置換）。0 以下は削除。
 * @param {Map<string,number>} cart @param {CartAnswers} a @param {CartT} T
 * @returns {{cart:Map<string,number>, info:{added:{id:string,qty:number}[], fix:string|null, dup:boolean}}}
 */
export function applyCart(cart, a, T) {
  const out = new Map(cart);
  const f = a.fix;
  const fixOk = f.kind !== "none" && f.kp >= T.kind && f.target !== "none" && f.tp >= T.target;
  /** @type {{id:string,qty:number}[]} */ const added = [];
  let dup = false;
  const swapOk = fixOk && f.kind === "swap" && f.to !== "none" && f.top >= T.to && f.to !== f.target;
  /** @type {Set<string>} */ const seen = new Set();
  for (const n of [a.new1, a.new2, a.new3]) {
    if (n.item === "none" || n.p < T.item) continue;
    if (seen.has(n.item)) continue; // new1〜new3 のうち同じ品目: 1回だけ数える
    seen.add(n.item);
    // 二重計上回避(置換): 「生1個レモンサワー変更」を新規レモンサワー＋置換先レモンサワーで2回数えない
    if (swapOk && f.to === n.item) { dup = true; continue; }
    const q = n.qty !== "none" && n.qp >= T.qty ? Number(n.qty) : 1;
    // 二重計上回避: 同じ回答で「新規 X」かつ「X の個数変更」なら、新規分は足さない（個数変更が上書きする）
    if (fixOk && f.kind === "qty" && f.target === n.item) { dup = true; continue; }
    out.set(n.item, (out.get(n.item) ?? 0) + q);
    added.push({ id: n.item, qty: q });
  }
  /** @type {string|null} */ let fix = null;
  if (fixOk) {
    const t = f.target, fq = f.qty !== "none" && f.qp >= T.fixqty ? Number(f.qty) : null;
    const have = out.get(t) ?? 0;
    // 取消/置換の個数: 確信（QTY しきい値以上）かつ対象の現在数以下のときだけ使う。それ以外は対象の全数（文脈の個数が漏れても対象以上は動かさない）
    const mq = f.qty !== "none" && f.qp >= T.qty && Number(f.qty) <= have ? Number(f.qty) : null;
    if (f.kind === "qty") { if (fq != null) { out.set(t, fq); fix = `qty ${t}=${fq}`; } }
    else if (f.kind === "cancel") {
      if (mq != null) out.set(t, have - mq); else out.set(t, 0);
      fix = `cancel ${t}${mq != null ? " -" + mq : ""}`;
    } else if (f.kind === "swap" && f.to !== "none" && f.top >= T.to && f.to !== t && have > 0) {
      const n = mq ?? have;
      out.set(t, have - n); out.set(f.to, (out.get(f.to) ?? 0) + n);
      fix = `swap ${t} -> ${f.to} x${n}`;
    }
  }
  for (const [k, v] of [...out]) if (v <= 0) out.delete(k);
  return { cart: out, info: { added, fix, dup } };
}

/**
 * 早期確定してよい答えか: 新規品目は全て個数が明示されている（「唐揚げ」だけで「1個」が続く、を確定しない）。
 * 新規品目も訂正も無い答えは確定しても意味がないので false。
 * @param {CartAnswers} a @param {CartT} T
 */
export function earlySafe(a, T) {
  let any = false;
  const FORM = 0.3; // しきい値未満でも 0.3 以上は「言いかけ」: 続きで確定するかもしれないので待つ
  for (const n of [a.new1, a.new2, a.new3]) if (n.item !== "none" && n.p >= FORM && n.p < T.item) return false;
  const g = a.fix;
  if (g.kind !== "none" && ((g.kp >= FORM && g.kp < T.kind) || (g.target !== "none" && g.tp >= FORM && g.tp < T.target) || (g.to !== "none" && g.top >= FORM && g.top < T.to))) return false;
  for (const n of [a.new1, a.new2, a.new3]) {
    if (n.item === "none" || n.p < T.item) continue;
    if (n.qty === "none" || n.qp < T.qty) return false;
    any = true;
  }
  const f = a.fix;
  if (f.kind !== "none" && f.kp >= T.kind && f.target !== "none" && f.tp >= T.target) any = true;
  return any;
}

/** 空の回答（何も注文/訂正しない） @type {any} */
export const EMPTY_ANS = { new1: { item: "none", p: 1, qty: "none", qp: 1 }, new2: { item: "none", p: 1, qty: "none", qp: 1 }, new3: { item: "none", p: 1, qty: "none", qp: 1 }, fix: { kind: "none", kp: 1, target: "none", tp: 1, qty: "none", qp: 1, to: "none", top: 1 } };
const FILLER = /^(えーと|えっと|えー|あーっと|あー|あのー|あの|あっ|あ|はい|じゃあ|では|まあ|うーん)+/;
const ASK = "(お願い(します|いたします)?|おねがい(します|いたします)?|大丈夫(です)?|いいです|結構です)";
const DONE_RES = [
  /^(以上|いじょう)(で|です|でお願い(します|いたします)?|でおねがい(します|いたします)?|でいい(です)?|で大丈夫(です)?|で結構です|でございます|になります)$/, // 素の「以上」は不可（「3個以上」「以上の」を避ける）
  new RegExp("^(いったん|一旦|とりあえず|ひとまず|一応)(それで|これで|以上で|以上です|以上)" + ASK + "?$"),
  new RegExp("^(それで|これで)" + ASK + "$"),
];
const TAIL = /^(お願い(します|いたします)?|おねがい(します|いたします)?|です|ね|よろしく(お願い(します)?)?)$/;
/** @param {string} text */
const clauses = (text) => text.split(/[、。，,．.！!？?…\s]+/).map((c) => c.replace(FILLER, "")).filter(Boolean);
/** 注文を締める合図か（節ごとに全体一致。「3個以上で」など語の途中の「以上」では発火しない）。直前の節が合図で、末尾が「お願いします」等だけでもよい @param {string} text */
export function isOrderDone(text) {
  const cs = clauses(text); if (!cs.length) return false;
  const isDone = (/** @type {string} */ c) => DONE_RES.some((r) => r.test(c));
  const last = cs[cs.length - 1];
  return isDone(last) || (cs.length > 1 && TAIL.test(last) && isDone(cs[cs.length - 2]));
}
/** 合図しか含まない発話か（Jev を呼ばずに処理できる） @param {string} text */
export function isOnlyDone(text) {
  const cs = clauses(text); if (!cs.length || !isOrderDone(text)) return false;
  return cs.every((c) => DONE_RES.some((r) => r.test(c)) || TAIL.test(c));
}
const ADD_CUE = /(追加|もう|さらに|プラス|おかわり)/;

const PUNCT = /[\s、。，,．.！!？?…]/;
/** 空白・句読点を除いた比較用の文字列（投機要求/早期確定と final の一致判定に使う） */
export const normText = (/** @type {string} */ s) => s.replace(/[\s、。，,．.！!？?…]+/g, "");
/**
 * text の先頭が（正規化して）prefixNorm と一致するなら、その直後の生テキスト（残り）を返す。一致しなければ null。
 * @param {string} text @param {string} prefixNorm @returns {string|null}
 */
export function splitAfterNorm(text, prefixNorm) {
  if (!prefixNorm) return text;
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (!PUNCT.test(text[i])) n++;
    if (n === prefixNorm.length) return normText(text.slice(0, i + 1)) === prefixNorm ? text.slice(i + 1) : null;
  }
  return null;
}

/**
 * ASR 確定セグメントのキュー + 投機送信(speculative) + 早期確定(early commit)。
 * - 1リクエスト = 1セグメント。応答待ちの間に来たセグメントは待たせる（直列）。位置はセグメント末尾（途中では切らない）。
 * - interim が1語増えるたびに、同じ cart/processed で投機リクエストを送る（最大2並列・最小間隔付き）。
 * - 早期確定: interim（確定済み部分を除いた「残り」）が STABLE_MS 変化せず、その正規化テキストに投機の答えがあれば、
 *   Chrome の final を待たずにカートへ適用し processed に加える。final が来たら照合する:
 *   (a) 一致 → 何もしない / (b) final が早期確定テキストを延長 → 残りを新セグメントとして処理 / (c) 食い違い → 早期確定前のスナップショットへ戻して final 全体を処理。
 * - 投機の最新応答は provisional（仮表示）として取り出せる。
 * @typedef {{id:number,key:string,norm:string,text:string,sentAt:number,ans:any}} Spec
 * @typedef {{id:number,cart:[string,number][],processed:string,text:string,spec:boolean}} CartReq
 */
export class CartEngine {
  /** @param {any} C @param {(req:CartReq)=>void} send */
  constructor(C, send) {
    this.C = C; this.send = send; /** @type {number} */ this.nextId = 1;
    /** @type {number} */ this.minGapMs = C.CART_SPEC_MIN_GAP_MS ?? 150;
    /** @type {number} */ this.maxSpec = C.CART_SPEC_MAX_INFLIGHT ?? 2;
    /** @type {number} */ this.stableMs = C.CART_STABLE_MS ?? 300;
    /** @type {boolean} */ this.speculate = true;
    /** 語が増えるたびの投機送信（仮表示用）。false なら早期確定のための投機だけ送る @type {boolean} */ this.wordSpec = true;
    /** @type {boolean} */ this.earlyOn = !!C.CART_EARLY_COMMIT;
    /** 注文を締める合図を含むセグメントを適用し終えたら呼ぶ @type {((text:string)=>void)|null} */ this.onDone = null;
    /** 品目id → 名前と別名。断片の再結合に使う（空なら無効） @type {Map<string,string[]>} */ this.aliases = new Map();
    /** @type {string} */ this.sufRaw = ""; /** @type {string} */ this.sufNorm = ""; /** @type {number} */ this.stableSince = 0; /** @type {number} */ this.lastNow = 0;
    this.reset();
  }
  reset() {
    /** @type {string} */ this.processed = "";
    /** @type {{text:string,t:number}[]} */ this.queue = [];
    /** @type {Map<string,number>} */ this.cart = new Map();
    /** @type {{id:number,text:string,t:number,viaSpec:boolean}|null} */ this.pending = null;
    /** @type {{t:number,text:string,cart:Map<string,number>,info:any,ans:any,finalAt:number,viaSpec:boolean,early?:boolean,rollback?:boolean,confirmed?:boolean}[]} */ this.events = [];
    /** @type {Spec[]} */ this.specs = [];
    /** @type {number} */ this.lastWords = 0;
    /** @type {number} */ this.lastSpecAt = -Infinity;
    /** 現在の Chrome セグメント内で早期確定した分。snaps[0] が最初の早期確定の直前の状態 @type {{norm:string,snaps:{cart:Map<string,number>,processed:string}[]}} */
    this.early = { norm: "", snaps: [] };
    /** 仮表示の状態（現在のセグメント分） @type {{key:string,shown:Map<string,number>,norms:string[],fix:any,removed:Set<string>}|null} */ this.pv = null;
    /** @type {string} */ this.sufNorm = ""; /** @type {string} */ this.sufRaw = "";
    /** @type {number} */ this.stableSince = 0; /** @type {number} */ this.lastNow = 0;
    /** 直前のセグメント（正規化テキストと、そこで追加された品目id） @type {{norm:string,ids:Set<string>}|null} */ this.prevAdded = null;
    // nextId は戻さない（リセット後に古い応答と id が衝突しないように）
  }
  ctxKey() { return this.processed + "\u0000" + JSON.stringify([...this.cart]); }
  /** Chrome の final セグメント。早期確定済みなら照合してから処理する @param {string} text @param {number} now */
  addSegment(text, now) {
    if (!text.trim()) return;
    this.lastNow = now; this.lastWords = 0; this.sufNorm = ""; this.sufRaw = ""; this.stableSince = now;
    if (this.early.norm) {
      const ne = this.early.norm, nf = normText(text);
      if (nf === ne) { // (a) 一致
        const last = this.events[this.events.length - 1]; if (last) last.confirmed = true;
        this.early = { norm: "", snaps: [] }; return;
      }
      if (nf.startsWith(ne)) { // (b) 延長: 残りだけ新セグメント
        const suf = splitAfterNorm(text, ne);
        this.early = { norm: "", snaps: [] };
        if (suf && normText(suf)) { this.queue.push({ text: suf, t: now }); this.pump(now); }
        return;
      }
      // (c) 食い違い: 早期確定前に戻して final 全体を通常処理
      const snap = this.early.snaps[0];
      this.cart = new Map(snap.cart); this.processed = snap.processed; this.specs = [];
      this.events.push({ t: now, text, cart: new Map(this.cart), info: { rollback: true }, ans: null, finalAt: now, viaSpec: false, rollback: true });
      this.early = { norm: "", snaps: [] };
    }
    this.queue.push({ text, t: now }); this.pump(now);
  }
  /** @param {number} now */
  pump(now) {
    while (!this.pending && this.queue.length) {
      const { text, t } = /** @type {{text:string,t:number}} */ (this.queue.shift());
      if (isOnlyDone(text)) { this.commit(text, EMPTY_ANS, now, t, false); continue; } // 合図だけの発話は Jev に聞かない
      const norm = normText(text), key = this.ctxKey();
      const spec = [...this.specs].reverse().find((s) => s.key === key && s.norm === norm);
      if (spec && spec.ans) { this.commit(text, spec.ans, now, t, true); continue; }
      if (spec) { this.pending = { id: spec.id, text, t, viaSpec: true }; return; } // 投機が飛行中: その応答を待つ
      const id = this.nextId++;
      this.pending = { id, text, t, viaSpec: false };
      this.send({ id, cart: [...this.cart], processed: this.processed, text, spec: false });
    }
  }
  /** @param {string} text @param {any} ans @param {number} now @param {number} finalAt @param {boolean} viaSpec */
  commit(text, ans, now, finalAt, viaSpec) {
    const r = applyCart(this.cart, this.flavorSwap(text, this.rejoin(text, this.restate(text, ans))), cartT(this.C));
    this.prevAdded = { norm: normText(text), ids: new Set(r.info.added.map((x) => x.id)) };
    this.cart = r.cart; this.processed += text; this.pending = null; this.specs = [];
    this.events.push({ t: now, text, cart: new Map(this.cart), info: r.info, ans, finalAt, viaSpec });
    if (this.onDone && isOrderDone(text)) this.onDone(text);
  }
  /**
   * 言い直し（同じ内容の復唱）は何もしない: 新規スロットの品目が既にカートにあり、個数が明示されていて現在数と同じで、
   * 追加の合図（追加/もう/さらに/プラス/おかわり）が無いなら、そのスロットは適用しない。「あと」は列挙の接続語なので合図ではない。
   * @param {string} text @param {CartAnswers} ans @returns {CartAnswers}
   */
  restate(text, ans) {
    if (ADD_CUE.test(text)) return ans;
    const T = cartT(this.C);
    /** @param {NewAns} n */
    const fix = (n) => (n.item !== "none" && n.p >= T.item && n.qty !== "none" && n.qp >= T.qty && this.cart.get(n.item) === Number(n.qty) ? { ...n, item: "none" } : n);
    return { ...ans, new1: fix(ans.new1), new2: fix(ans.new2), new3: fix(ans.new3) };
  }
  /**
   * 訂正の言い方（やっぱ/じゃなくて/〜に変更/〜にして/〜でお願い）に続く「たれ/塩」だけの発話は新規注文ではなく、
   * カートにある同じ品目の別味（id が *_tare / *_shio で基底が同じ）の置換にする（安全網。プロンプト側でも指示している）。
   * 条件: 新規品目がカート内の品目の味違い・個数の明示なし・文に訂正の合図あり。
   * @param {string} text @param {CartAnswers} ans @returns {CartAnswers}
   */
  flavorSwap(text, ans) {
    if (!/(やっぱ|じゃなくて|じゃなく|ではなく|に変更|に替え|に変え|にして|でお願い)/.test(text)) return ans;
    const T = cartT(this.C), flip = { tare: "shio", shio: "tare" };
    let out = ans;
    for (const key of /** @type {const} */ (["new1", "new2", "new3"])) {
      const n = out[key], m = n.item.match(/^(.*)_(tare|shio)$/);
      if (!m || n.p < T.item || (n.qty !== "none" && n.qp >= T.qty)) continue;
      const sib = `${m[1]}_${flip[/** @type {"tare"|"shio"} */ (m[2])]}`;
      if ((this.cart.get(sib) ?? 0) <= 0) continue;
      out = { ...out, [key]: { ...n, item: "none" }, fix: { kind: "swap", kp: 1, target: sib, tp: 1, qty: "none", qp: 0, to: n.item, top: 1 } };
    }
    // Jev が swap と答えたが対象(替え前)に替え先と同じ品目を挙げた/対象が不確か → 味違いの兄弟を替え前にする
    const f = out.fix, m = f.to.match(/^(.*)_(tare|shio)$/);
    if (f.kind === "swap" && f.kp >= T.kind && m) {
      const sib = `${m[1]}_${flip[/** @type {"tare"|"shio"} */ (m[2])]}`;
      if ((this.cart.get(sib) ?? 0) > 0 && ((this.cart.get(f.target) ?? 0) <= 0 || f.target === f.to || f.tp < T.target))
        out = { ...out, fix: { ...f, target: sib, tp: 1, top: Math.max(f.top, T.to) } };
    }
    return out;
  }
  /**
   * 断片の再結合（安全網）: ASR が語の途中で区切った（「あとレモン」|「サワー」）とき、後半を新規注文にしない。
   * 新セグメントの new 品目が直前セグメントで追加された品目と同じ・個数の明示なし・新セグメント自身にはその品目名が丸ごと無く、
   * かつ（直前+新で名前が境界をまたいで成立する、または新セグメントが名前の一部）なら、その new は無かったことにする。
   * @param {string} text @param {CartAnswers} ans @returns {CartAnswers}
   */
  rejoin(text, ans) {
    const pa = this.prevAdded;
    if (!pa || !pa.ids.size || !this.aliases.size) return ans;
    const nt = normText(text), qmin = cartT(this.C).qty;
    /** @param {NewAns} n */
    const fix = (n) => {
      if (n.item === "none" || !pa.ids.has(n.item)) return n;
      if (n.qty !== "none" && n.qp >= qmin) return n;
      const names = (this.aliases.get(n.item) ?? []).map(normText).filter(Boolean);
      if (!nt || names.some((a) => nt.includes(a))) return n;
      const cat = pa.norm + nt, L = pa.norm.length;
      const crossing = names.some((a) => { for (let i = cat.indexOf(a); i >= 0; i = cat.indexOf(a, i + 1)) if (i < L && i + a.length > L) return true; return false; });
      return crossing || names.some((a) => a.includes(nt)) ? { ...n, item: "none" } : n;
    };
    return { ...ans, new1: fix(ans.new1), new2: fix(ans.new2), new3: fix(ans.new3) };
  }
  /** @param {string} text @param {number} now */
  sendSpec(text, now) {
    const id = this.nextId++;
    this.specs.push({ id, key: this.ctxKey(), norm: normText(text), text, sentAt: now, ans: null });
    this.lastSpecAt = now;
    this.send({ id, cart: [...this.cart], processed: this.processed, text, spec: true });
  }
  /** interim テキストが更新された（Chrome セグメント先頭からの全体）。残り(確定済み部分の後)を投機送信・安定判定に使う @param {string} text @param {number} now */
  onInterim(text, now) {
    this.lastNow = now;
    if (this.pending || this.queue.length) return;
    const suf = this.early.norm ? splitAfterNorm(text, this.early.norm) : text;
    if (suf == null) { this.sufNorm = ""; return; } // ASR が確定済みの部分を書き換えた → final で照合（早期確定は止める）
    const norm = normText(suf);
    if (norm !== this.sufNorm) { this.sufNorm = norm; this.sufRaw = suf; this.stableSince = now; }
    if (!norm || !this.speculate || !this.wordSpec) return;
    const wc = wordCount(suf);
    if (wc < this.lastWords) this.lastWords = wc;
    const key = this.ctxKey();
    if (wc <= this.lastWords || this.specs.some((s) => s.key === key && s.norm === norm)) return;
    if (now - this.lastSpecAt < this.minGapMs || this.specs.filter((s) => !s.ans).length >= this.maxSpec) return;
    this.lastWords = wc;
    this.sendSpec(suf, now);
  }
  /** 時間経過 / 応答到着のたびに呼ぶ: 安定していて答えがあれば早期確定 @param {number} now */
  tick(now) {
    this.lastNow = now;
    if (!this.earlyOn || this.pending || this.queue.length || !this.sufNorm) return;
    if (now - this.stableSince < this.stableMs) return;
    if (isOnlyDone(this.sufRaw)) { // 合図だけの安定した断片: Jev なしで早期確定
      this.early.snaps.push({ cart: new Map(this.cart), processed: this.processed });
      this.early.norm += this.sufNorm;
      this.commit(this.sufRaw, EMPTY_ANS, now, now, false);
      this.events[this.events.length - 1].early = true;
      this.sufNorm = ""; this.sufRaw = ""; this.lastWords = 0; this.stableSince = now;
      return;
    }
    const key = this.ctxKey();
    const spec = [...this.specs].reverse().find((s) => s.key === key && s.norm === this.sufNorm);
    if (!spec) { this.sendSpec(this.sufRaw, now); return; }
    if (!spec.ans) return; // 飛行中: 応答到着時の tick で確定
    if (!earlySafe(spec.ans, cartT(this.C)) || this.earlyBlocked(spec.text)) return; // 個数が言い切られていない/何も無い断片は、続きが来るかもしれないので final まで待つ
    this.early.snaps.push({ cart: new Map(this.cart), processed: this.processed });
    this.early.norm += this.sufNorm;
    this.commit(spec.text, spec.ans, now, now, true);
    this.events[this.events.length - 1].early = true;
    this.sufNorm = ""; this.sufRaw = ""; this.lastWords = 0; this.stableSince = now;
  }
  /** 文末が接続語（と/、/や/を/は）か、個数の付いていない品目名で終わる断片は早期確定しない（続きが来る） @param {string} text */
  earlyBlocked(text) {
    if (/[とやをは、，,]\s*$/.test(text.trim())) return true;
    const n = normText(text);
    for (const names of this.aliases.values()) for (const a of names) { const x = normText(a); if (x && n.endsWith(x)) return true; }
    return false;
  }
  /** 次に tick すべき絶対時刻（無ければ null） @returns {number|null} */
  nextWake() {
    if (!this.earlyOn || this.pending || this.queue.length || !this.sufNorm) return null;
    const w = this.stableSince + this.stableMs;
    return w > this.lastNow ? w : null;
  }
  /** @param {number} id @param {CartAnswers} ans @param {number} now */
  onResponse(id, ans, now) {
    this.lastNow = now;
    if (this.pending && this.pending.id === id) {
      const p = this.pending;
      this.commit(p.text, ans, now, p.t, p.viaSpec);
      this.pump(now);
      return;
    }
    const s = this.specs.find((x) => x.id === id);
    if (s) { s.ans = ans; this.provUpdate(s); this.tick(now); }
  }
  /** 通信エラー: 確定要求は再送、投機は捨てる @param {number} id @param {number} now */
  onError(id, now) {
    this.specs = this.specs.filter((s) => s.id !== id);
    if (this.pending && this.pending.id === id) {
      this.queue.unshift({ text: this.pending.text, t: this.pending.t }); this.pending = null; this.pump(now);
    }
  }
  /**
   * 仮表示の状態更新（ヒステリシス）。現在のセグメント（ctxKey が同じ間）の投機応答を順に取り込む。
   * 出る: 品目 p>=ITEM。残る: 後の答えで p が下がっても HIDE 以上なら。消える: 自分の p<HIDE / 別の答えが DROP 以上で「無い」 / 取消の訂正。
   * 個数: 明示（qp>=QTY）なら更新するが、下げるのは qp>=DROP のときだけ。qty なし/低確信なら直前の値を保つ。
   * 既に答えが来た長い文の strict prefix の答えは遅れて届いたものとして無視。確定・リセットで ctxKey が変わると作り直す。
   * @param {Spec} s
   */
  provUpdate(s) {
    const key = this.ctxKey();
    if (s.key !== key || !s.ans) return;
    if (!this.pv || this.pv.key !== key) this.pv = { key, shown: new Map(), norms: [], fix: null, removed: new Set() };
    const pv = this.pv, T = cartT(this.C), a = s.ans;
    const DROP = this.C.CART_PROV_DROP ?? 0.8, HIDE = this.C.CART_PROV_HIDE ?? 0.4;
    if (pv.norms.some((n) => n.length > s.norm.length && n.startsWith(s.norm))) return;
    pv.norms.push(s.norm);
    const slots = [a.new1, a.new2, a.new3];
    for (const n of slots) {
      if (n.item === "none") continue;
      const explicit = n.qty !== "none" && n.qp >= T.qty ? Number(n.qty) : null;
      const cur = pv.shown.get(n.item);
      if (cur == null) { if (n.p >= T.item) pv.shown.set(n.item, explicit ?? 1); continue; }
      if (n.p < HIDE) { pv.shown.delete(n.item); continue; }
      if (explicit != null && (explicit >= cur || n.qp >= DROP)) pv.shown.set(n.item, explicit);
    }
    const f = a.fix, fixOk = f.kind !== "none" && f.kp >= T.kind && f.target !== "none" && f.tp >= T.target;
    for (const id of [...pv.shown.keys()]) {
      if (slots.some((n) => n.item === id)) continue;
      if (a.new1.p >= DROP || (fixOk && f.kind === "cancel" && f.target === id)) pv.shown.delete(id); // 言い切りで「無い」/取消
    }
    // 取消/置換の対象は仮表示でも消えたままにする（ヒステリシス）。解除は fix なしの言い切り(kp>=DROP)、または同じ対象の個数訂正のみ。
    // 置換先の確信が足りなくて applyCart が置換を適用しない答えが来ても、対象は戻さない。
    if (fixOk && (f.kind === "cancel" || f.kind === "swap")) { pv.removed.add(f.target); pv.fix = f; }
    else if (f.kind === "none" && f.kp >= DROP) { pv.removed.clear(); pv.fix = null; }
    else if (fixOk) { pv.removed.delete(f.target); pv.fix = f; }
  }
  /** 仮表示用: 現在のセグメントの仮の状態を今のカートに当てたもの（無ければ null） @returns {Map<string,number>|null} */
  get provisional() {
    if (this.pending || this.queue.length) return null;
    const pv = this.pv;
    if (!pv || pv.key !== this.ctxKey()) return null;
    const none = { item: "none", p: 1, qty: "none", qp: 1 };
    const sl = [...pv.shown].slice(0, 3).map(([item, q]) => ({ item, p: 1, qty: String(q), qp: 1 }));
    const noFix = { kind: "none", kp: 1, target: "none", tp: 1, qty: "none", qp: 1, to: "none", top: 1 };
    const out = applyCart(this.cart, { new1: sl[0] ?? none, new2: sl[1] ?? none, new3: sl[2] ?? none, fix: pv.fix ?? noFix }, cartT(this.C)).cart;
    for (const id of pv.removed) if (!pv.shown.has(id)) out.delete(id);
    return out;
  }
}
