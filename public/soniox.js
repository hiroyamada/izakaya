// @ts-check
// Soniox リアルタイム ASR。SonioxState（トークン→テキストの純粋な状態機械。eval/スクリプトとも共有）と、ブラウザ用の SonioxClient。
//
// トークン規則（docs.soniox.com/stt/rt）:
//  - is_final:true は不変。is_final:false は毎メッセージごとに「今の非確定列」全体で置き換わる。
//  - エンドポイント検出: 区切りで直前までのトークンが final になり、特別トークン "<end>"(final) が1つ来る。
//  - {"type":"finalize"} 後は "<fin>" トークン(final) が来る。
//  - start_ms/end_ms はストリーム先頭からの音声時刻(ms)。

/** @typedef {{text:string,start_ms?:number,end_ms?:number,is_final?:boolean,confidence?:number}} SToken */
/** @typedef {{text:string,endMs:number,latencyMs:number}} TokLat */

export class SonioxState {
  constructor() {
    /** 確定済み全文（<end> をまたいで蓄積） @type {string} */ this.finalAll = "";
    /** 直近のエンドポイント以降の確定テキスト @type {string} */ this.segFinal = "";
    /** 現在の非確定テキスト @type {string} */ this.nonFinal = "";
    /** @type {TokLat[]} */ this.lat = [];
    /** 各トークンが（非確定でも）最初に現れた時点の遅延: 到着時の音声時計 − end_ms @type {number[]} */ this.firstSeen = [];
    /** @type {Set<string>} */ this.seen = new Set();
    /** @type {{audioMs:number,kind:string,text:string}[]} */ this.boundaries = [];
  }
  reset() { this.finalAll = ""; this.segFinal = ""; this.nonFinal = ""; this.lat = []; this.firstSeen = []; this.seen = new Set(); this.boundaries = []; }
  /** セグメント先頭からの全体（確定＋非確定）: CartEngine.onInterim に渡す */
  get segmentText() { return this.segFinal + this.nonFinal; }
  /**
   * 1 メッセージを取り込む。audioMs = その時点までに送った音声の長さ(ms)。
   * @param {{tokens?:SToken[]}} msg @param {number} audioMs
   * @returns {{segments:{text:string,kind:string}[],finals:TokLat[],finalChanged:boolean}}
   */
  feed(msg, audioMs) {
    /** @type {{text:string,kind:string}[]} */ const segments = [];
    /** @type {TokLat[]} */ const finals = [];
    let nf = "";
    for (const t of msg.tokens ?? []) {
      if (t.text === "<end>" || t.text === "<fin>") { // 区切り: ここまでの確定テキストが1セグメント
        const kind = t.text === "<end>" ? "endpoint" : "finalize";
        this.boundaries.push({ audioMs, kind, text: this.segFinal });
        if (this.segFinal.trim()) segments.push({ text: this.segFinal, kind });
        this.segFinal = ""; continue;
      }
      if (typeof t.end_ms === "number") { const k = t.start_ms + ":" + t.text; if (!this.seen.has(k)) { this.seen.add(k); this.firstSeen.push(audioMs - t.end_ms); } }
      if (t.is_final) {
        this.segFinal += t.text; this.finalAll += t.text;
        if (typeof t.end_ms === "number") { const l = { text: t.text, endMs: t.end_ms, latencyMs: audioMs - t.end_ms }; finals.push(l); this.lat.push(l); }
      } else nf += t.text;
    }
    this.nonFinal = nf;
    return { segments, finals, finalChanged: finals.length > 0 };
  }
}

/** 最初に送る設定メッセージ（ブラウザ・オフラインスクリプト共通。api_key は一時キー） @param {string} apiKey @param {any} C @param {string[]} terms */
export function buildStartConfig(apiKey, C, terms) {
  /** @type {Record<string, any>} */
  const cfg = {
    api_key: apiKey, model: C.SONIOX_MODEL,
    audio_format: "pcm_s16le", sample_rate: 16000, num_channels: 1,
    language_hints: C.SONIOX_LANGUAGE_HINTS,
    context: { general: [{ key: "domain", value: "居酒屋の注文" }], terms },
    enable_endpoint_detection: true, max_endpoint_delay_ms: C.SONIOX_MAX_ENDPOINT_DELAY_MS,
  };
  if (C.SONIOX_ENDPOINT_LATENCY_LEVEL != null) cfg.endpoint_latency_adjustment_level = C.SONIOX_ENDPOINT_LATENCY_LEVEL;
  if (C.SONIOX_ENDPOINT_SENSITIVITY != null) cfg.endpoint_sensitivity = C.SONIOX_ENDPOINT_SENSITIVITY;
  return cfg;
}

/** @param {number[]} xs @param {number} p 0..1 */
export function pctile(xs, p) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
}

/**
 * ブラウザ用クライアント: 一時キー取得 → getUserMedia → AudioWorklet(PCM s16le 16kHz) → WebSocket。
 * 音声時計 = 送った PCM のサンプル数 / 16 (ms)。
 */
export class SonioxClient {
  /**
   * @param {{terms:string[],cfg:any,onMessage:(msg:any,audioMs:number)=>void,onStatus:(s:string,detail?:string)=>void,getStartConfig:(apiKey:string)=>any}} o
   */
  constructor(o) {
    this.o = o; /** @type {WebSocket|null} */ this.ws = null; /** @type {AudioContext|null} */ this.ctx = null;
    /** @type {MediaStream|null} */ this.stream = null; this.gen = 0; this.sentSamples = 0; this.t0 = 0;
    /** @type {boolean} */ this.open = false; /** @type {AudioWorkletNode|null} */ this.node = null; this.bytesSent = 0;
    this.status = "idle";
  }
  /** @param {string} s @param {string} [d] */
  setStatus(s, d) { this.status = s; this.o.onStatus(s, d); }
  get audioMs() { return this.sentSamples / 16; }
  /** マイクを開き、ストリームを開始する */
  async start() {
    this.setStatus("connecting");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      this.ctx = new AudioContext({ sampleRate: 16000 });
      await this.ctx.audioWorklet.addModule("/pcm-worklet.js");
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(this.ctx, "pcm-processor", { processorOptions: { chunkMs: this.o.cfg.SONIOX_CHUNK_MS ?? 40 } });
      this.node.port.onmessage = (e) => this.onPcm(e.data);
      src.connect(this.node); // 出力には繋がない（ハウリング防止）
      await this.connect();
    } catch (e) { this.stop(); this.setStatus("error", String(/** @type {any} */ (e).message ?? e)); throw e; }
  }
  /** 新しい WebSocket セッションを張る（リセット時にも使う。音声時計はゼロに戻る） */
  async connect() {
    const gen = ++this.gen; this.open = false; this.sentSamples = 0; this.bytesSent = 0;
    try { this.ws?.close(); } catch {}
    this.setStatus("connecting");
    const kr = await fetch("/api/soniox-key");
    const kd = await kr.json();
    if (gen !== this.gen) return;
    if (!kr.ok) { this.setStatus("error", kd.error || "HTTP " + kr.status); throw new Error(kd.error || "soniox-key " + kr.status); }
    const ws = new WebSocket(kd.wsUrl); this.ws = ws; ws.binaryType = "arraybuffer";
    ws.onopen = () => { if (gen !== this.gen) return; ws.send(JSON.stringify(this.o.getStartConfig(kd.apiKey))); this.open = true; this.t0 = performance.now(); this.setStatus("connected"); };
    ws.onmessage = (e) => {
      if (gen !== this.gen) return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.error_code) { this.setStatus("error", `${m.error_code}: ${m.error_message ?? ""}`); return; }
      this.o.onMessage(m, this.audioMs);
      if (m.finished) this.setStatus("finished");
    };
    ws.onerror = () => { if (gen === this.gen) this.setStatus("error", "WebSocket エラー"); };
    ws.onclose = () => { if (gen === this.gen && this.status !== "finished" && this.status !== "error") this.setStatus("closed"); };
  }
  /** @param {ArrayBuffer} buf */
  onPcm(buf) {
    if (!this.open || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(buf); this.sentSamples += buf.byteLength / 2; this.bytesSent += buf.byteLength;
  }
  /** 区切りを強制する（マイク停止時など） */
  finalize() { if (this.open && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "finalize" })); }
  /** 停止: 残りを確定させるため空フレームでストリームを閉じ、マイクを離す */
  stop() {
    try { if (this.open && this.ws?.readyState === WebSocket.OPEN) { this.ws.send(JSON.stringify({ type: "finalize" })); this.ws.send(""); } } catch {}
    this.open = false;
    const ws = this.ws; setTimeout(() => { try { ws?.close(); } catch {} }, 1500); // finished を受け取る猶予
    try { this.node?.disconnect(); } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.ctx?.close(); } catch {}
    this.node = null; this.stream = null; this.ctx = null;
    if (this.status !== "error") this.setStatus("idle");
  }
}
