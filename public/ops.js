// @ts-check
// ops モード: カート reducer（純関数）と送信/応答制御エンジン。ブラウザと eval で共用。
import { wordCount, isFillerOnly, wordEnds, chunkEnds, CORRECTION_CUE } from "./words.js";

/**
 * @typedef {"add"|"set"|"cancel"|"fix"|"replace"|"other"} OpKind
 * @typedef {{op:OpKind,item:string|null,qty:number|null,from?:string|null}} Op
 * @typedef {{cart:Map<string,number>,last:{op:Op,before:Map<string,number>}|null}} CartState
 * @typedef {Op & {complete:number}} OpResult
 */

/** @returns {CartState} */
export const emptyState = () => ({ cart: new Map(), last: null });

/** @param {Map<string,number>} cart @param {string} item @param {number} delta */
function bump(cart, item, delta) {
  const q = (cart.get(item) ?? 0) + delta;
  if (q > 0) cart.set(item, q); else cart.delete(item);
}

/**
 * 1つの操作をカートに適用。無効(品目なし等)なら null。
 * @param {Map<string,number>} cart @param {Op} op @returns {Map<string,number>|null}
 */
function apply1(cart, op) {
  const c = new Map(cart);
  const { item, qty } = op;
  switch (op.op) {
    case "add": if (!item) return null; bump(c, item, qty ?? 1); return c;
    case "set": if (!item || qty == null) return null; if (qty > 0) c.set(item, qty); else c.delete(item); return c;
    case "cancel":
      if (!item) return null;
      if (qty != null) bump(c, item, -qty); else c.delete(item);
      return c;
    case "replace": // OPS_REPLACE: 置換元を qty 減らし、置換先を qty 増やす
      if (!item || !op.from) return null;
      bump(c, op.from, -(qty ?? 1)); bump(c, item, qty ?? 1); return c;
    default: return null;
  }
}

/**
 * 操作を適用して新しい状態を返す（元の状態は変更しない）。
 * 直前の訂正: 直前の操作を取り消し(= 適用前のカートに戻し)、qty だけ差し替え / 品目だけ差し替えて再適用。
 * @param {CartState} st @param {Op} op @returns {CartState}
 */
export function applyOp(st, op) {
  if (op.op === "other") return st;
  if (op.op === "fix") {
    if (!st.last) return st;
    const base = st.last.before;
    /** @type {Op} */ let redo;
    if (op.item) redo = { ...st.last.op, item: op.item };      // 品目の訂正: 同じ個数を新しい品目へ
    else if (op.qty != null) redo = { ...st.last.op, qty: op.qty }; // 個数だけの訂正
    else return st;
    const cart = apply1(base, redo);
    return cart ? { cart, last: { op: redo, before: base } } : st;
  }
  const cart = apply1(st.cart, op);
  return cart ? { cart, last: { op, before: st.cart } } : st;
}

/**
 * @typedef {{id:number,start:number,end:number,text:string,kind:"word"|"silence",sentAt:number,
 *   pending:boolean,timedOut:boolean,consumed:boolean,result:(any|null),error:(null|{status?:number,retryAfterMs?:number})}} OpReq
 * @typedef {{t:number,req:OpReq,result:any,applied:boolean,discarded:boolean,cart:Map<string,number>,commitTo:number}} OpEvent
 */

/** 確定位置の直後にある接続語（と/あと/句読点/空白）を読み飛ばす。「と枝豆」ではなく「枝豆」から次の断片を始めるため。 */
/** @param {string} text @param {number} pos */
export function skipJoiners(text, pos) {
  const m = /^(?:それと|あと|と|、|。|，|,|\s)+/.exec(text.slice(pos));
  return m ? pos + m[0].length : pos;
}

export class OpsEngine {
  /**
   * @param {{OPS_WORD_MIN:number,OPS_COMPLETE_MIN:number,OPS_COMPLETE_MIN_SILENCE:number,OPS_SILENCE_MS:number,OPS_TIMEOUT_MS:number}} cfg
   * @param {(req:OpReq)=>void} send 送信要求。応答が来たら onResponse/onError を呼ぶこと
   */
  constructor(cfg, send) {
    this.cfg = cfg; this.send = send;
    /** @type {string} */ this.text = "";
    /** @type {number} */ this.committed = 0;
    /** @type {number} */ this.nextId = 1;
    /** @type {OpReq[]} */ this.reqs = [];
    /** @type {CartState} */ this.state = emptyState();
    /** @type {OpEvent[]} */ this.events = [];
    /** @type {number} */ this.lastChangeAt = -Infinity;
    /** @type {number} */ this.sentWords = 0;
    /** @type {number|null} */ this.retryAt = null;
    /** @type {boolean} */ this.skipJoiners = true;
    this.reset();
  }
  reset() {
    this.text = ""; this.committed = 0; this.nextId = 1; this.reqs = []; this.state = emptyState();
    this.events = []; this.lastChangeAt = -Infinity; this.sentWords = 0; this.retryAt = null;
  }
  get tail() { return this.text.slice(this.committed); }
  get cart() { return this.state.cart; }
  get inflight() { return this.reqs.filter((r) => r.pending).length; }
  get lastOp() { return this.state.last?.op ?? null; }
  /** 送る価値のある tail か（空/フィラーのみは不可。訂正の合図は含めて送る） */
  sendable() { return !isFillerOnly(this.tail); }

  // ---- 送信ポリシー（派生クラスで差し替え） ----
  /** tail が変わった。既定(A): 2語以上で、語が増えるたびに tail 全体を送る @param {number} now */
  onChange(now) {
    const wc = wordCount(this.tail);
    if (wc < this.sentWords) this.sentWords = wc;
    if (wc >= this.cfg.OPS_WORD_MIN && this.sendable() && wc > this.sentWords) { this.sentWords = wc; this.issue("word", now); }
  }
  /** 位置が進んだ後の再送。既定(A): 残りが2語以上なら即送る @param {number} now */
  afterCommit(now) {
    this.sentWords = 0;
    const wc = wordCount(this.tail);
    if (wc >= this.cfg.OPS_WORD_MIN && this.sendable()) { this.sentWords = wc; this.issue("word", now); }
  }
  /**
   * 応答の解釈。commitTo=絶対位置。apply:カートに適用 / discard:破棄(その他)。何もしないなら null。
   * 既定(A): complete >= しきい値で、その要求の end まで確定。無音送信で op=その他 は破棄。
   * @param {OpReq} r @param {boolean} silence
   * @returns {{commitTo:number,apply?:boolean,discard?:boolean,op?:any,wait?:boolean}|null}
   */
  decide(r, silence) {
    const res = /** @type {any} */ (r.result);
    if (silence && res.op === "other") return { commitTo: r.end, discard: true };
    if (res.complete >= (silence ? this.cfg.OPS_COMPLETE_MIN_SILENCE : this.cfg.OPS_COMPLETE_MIN)) return { commitTo: r.end, apply: true, op: res };
    return null;
  }

  /** 文字起こし全文が更新された @param {string} text @param {number} now */
  setText(text, now) {
    if (text === this.text) return;
    this.text = text;
    if (this.committed > text.length) this.committed = text.length;
    this.lastChangeAt = now;
    this.onChange(now);
  }

  /** 同じ (start,end) が既にあれば再利用（無音扱いに格上げ）、無ければ新規送信
   * @param {"word"|"silence"} kind @param {number} now @param {number} [endPos] */
  issue(kind, now, endPos) {
    const start = this.committed, end = endPos ?? this.text.length;
    const dup = this.reqs.find((r) => r.start === start && r.end === end && !r.error && (!r.timedOut || r.result));
    if (dup) {
      if (kind === "silence" && dup.kind !== "silence") { dup.kind = "silence"; if (dup.result) dup.consumed = false; } // 閾値を緩めて再評価
      return dup;
    }
    /** @type {OpReq} */
    const r = { id: this.nextId++, start, end, text: this.text.slice(start, end), kind, sentAt: now, pending: true, timedOut: false, consumed: false, result: null, error: null };
    this.reqs.push(r);
    this.send(r);
    return r;
  }

  hasSilenceReq() {
    return this.reqs.some((r) => r.start === this.committed && r.end === this.text.length && r.kind === "silence");
  }

  /** 発話終了（マイク停止など）: 残りの tail を無音扱いで確定させる @param {number} now */
  finish(now) { if (this.sendable()) this.issue("silence", now); this.process(now); }

  /** 時間経過の処理: タイムアウト、429待ち、無音検出 @param {number} now */
  tick(now) {
    let resend = false;
    for (const r of this.reqs) {
      if (r.pending && now - r.sentAt >= this.cfg.OPS_TIMEOUT_MS) { r.pending = false; r.timedOut = true; resend = true; }
    }
    if (this.retryAt != null && now >= this.retryAt) { this.retryAt = null; resend = true; }
    if (resend && this.sendable() && this.retryAt == null) this.issue("word", now);
    if (this.sendable() && now - this.lastChangeAt >= this.cfg.OPS_SILENCE_MS) {
      if (!this.hasSilenceReq() && this.retryAt == null) this.issue("silence", now);
    }
    this.process(now);
  }

  /** 次に tick すべき絶対時刻（無ければ null） */
  nextWake() {
    /** @type {number[]} */ const c = [];
    for (const r of this.reqs) if (r.pending) c.push(r.sentAt + this.cfg.OPS_TIMEOUT_MS);
    if (this.retryAt != null) c.push(this.retryAt);
    if (this.sendable() && !this.hasSilenceReq() && this.retryAt == null) c.push(this.lastChangeAt + this.cfg.OPS_SILENCE_MS);
    return c.length ? Math.min(...c) : null;
  }

  /** @param {number} id @param {any} result @param {number} now */
  onResponse(id, result, now) {
    const r = this.reqs.find((x) => x.id === id);
    if (!r) return;
    r.pending = false; r.result = result; r.consumed = false; // タイムアウト後の遅延応答も、start が一致すれば有効
    this.process(now);
  }
  /** @param {number} id @param {{status?:number,retryAfterMs?:number}} err @param {number} now */
  onError(id, err, now) {
    const r = this.reqs.find((x) => x.id === id);
    if (!r) return;
    r.pending = false; r.error = err;
    if (err.status === 429) this.retryAt = now + (err.retryAfterMs ?? 1000);
    this.process(now);
  }

  /** 応答の適用。start が現在位置と違うものは無視。短い同 start の未完了があれば待つ。 @param {number} now */
  process(now) {
    for (;;) {
      const cand = this.reqs.filter((r) => r.start === this.committed && !r.consumed).sort((a, b) => a.end - b.end);
      let advanced = false;
      for (const r of cand) {
        if (r.pending) break; // 短い方の結果 or タイムアウトを待つ
        r.consumed = true;
        if (!r.result) continue; // タイムアウト/エラー
        const silence = r.kind === "silence";
        const d = this.decide(r, silence);
        if (d && d.wait) { r.consumed = false; break; } // 次の接頭辞の結果待ち
        if (!d) continue;
        // 破棄(その他)でも、訂正の合図を含む断片は捨てない（後続と合わせて再判定）
        if (d.discard && CORRECTION_CUE.test(this.text.slice(r.start, d.commitTo))) continue;
        if (d.apply) this.state = applyOp(this.state, d.op);
        this.committed = this.skipJoiners ? skipJoiners(this.text, d.commitTo) : d.commitTo;
        this.events.push({ t: now, req: r, result: r.result, applied: !!d.apply, discarded: !!d.discard, cart: new Map(this.state.cart), commitTo: d.commitTo });
        this.afterCommit(now);
        advanced = true;
        break;
      }
      if (!advanced) return;
    }
  }
}

/** 案C: 先頭から1,2,3…N語の接頭辞を並列に送り、complete>=閾値の最短接頭辞で確定する。 */
export class OpsEngineC extends OpsEngine {
  /** @param {any} cfg @param {(req:OpReq)=>void} send @param {number} [maxN] @param {{lo:number,delta:number}|null} [drop] */
  constructor(cfg, send, maxN = 12, drop = null) {
    super(cfg, send); this.maxN = maxN;
    /** @type {boolean} */ this.dropRule = !!drop; this.dropLo = drop?.lo ?? 0.5; this.dropDelta = drop?.delta ?? 0.25;
  }
  /** @param {number} now */
  fan(now) {
    const ends = chunkEnds(this.tail);
    for (let n = 1; n <= Math.min(ends.length, this.maxN); n++) {
      const end = this.committed + ends[n - 1];
      if (isFillerOnly(this.text.slice(this.committed, end))) continue;
      this.issue("word", now, end);
    }
  }
  /** @param {number} now */
  onChange(now) { this.fan(now); }
  /** @param {number} now */
  afterCommit(now) { this.fan(now); }
  /**
   * 拡張(dropRule): complete が閾値未満でも、次の接頭辞で complete が大きく下がる(＝次の語で「言いかけ」になった)なら、
   * その接頭辞で操作が言い終わっていたとみなして確定する。
   * @param {OpReq} r @param {boolean} silence
   */
  decide(r, silence) {
    const base = super.decide(r, silence);
    if (base || !this.dropRule || silence) return base;
    const c = r.result.complete;
    if (c < this.dropLo) return null;
    const next = this.reqs.filter((x) => x.start === r.start && x.end > r.end).sort((a, b) => a.end - b.end)[0];
    if (!next || next.error || next.timedOut && !next.result) return null;
    if (next.pending) return { commitTo: r.end, wait: true };
    if (c - next.result.complete >= this.dropDelta) return { commitTo: r.end, apply: true, op: r.result };
    return null;
  }
}

/**
 * 案B: 単語の区切りに①②…を付けた tail を送り、「最初の操作が終わる直後の目印」を選ばせる。
 * result: {mkind:"marker"|"none_yet"|"no_op", marker:number(1始まり), mp:number, op,item,qty,from}
 */
export class OpsEngineB extends OpsEngine {
  /** @param {any} cfg @param {(req:OpReq)=>void} send @param {{markers?:number,tau?:number,tauSilence?:number}} [o] */
  constructor(cfg, send, o = {}) {
    super(cfg, send);
    this.markers = o.markers ?? 12; this.tau = o.tau ?? 0.5; this.tauSilence = o.tauSilence ?? 0.5;
  }
  /** @param {OpReq} r @param {boolean} silence */
  decide(r, silence) {
    const res = /** @type {any} */ (r.result);
    if (res.mkind === "no_op") return silence && res.mp >= this.tauSilence ? { commitTo: r.end, discard: true } : null;
    if (res.mkind !== "marker") return null;
    const ends = chunkEnds(r.text);
    const m = res.marker;
    if (!(m >= 1 && m <= Math.min(ends.length, this.markers))) return null;
    const isLast = m >= ends.length; // 目印の後に語が続かない
    if (isLast && !silence) return null; // 次の語か無音を待つ
    if (res.mp < (isLast ? this.tauSilence : this.tau)) return null;
    const commitTo = r.start + ends[m - 1];
    if (res.op === "other") return { commitTo, discard: true };
    return { commitTo, apply: true, op: res };
  }
}
