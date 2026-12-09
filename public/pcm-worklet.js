// マイク入力を 16kHz mono s16le の PCM チャンクにして main へ送る AudioWorklet
class PcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {};
    this.ratio = sampleRate / 16000; // 入力/出力のサンプル比（コンテキストが 16k ならほぼ 1）
    this.chunk = Math.round(16 * (o.chunkMs || 40)); // 出力サンプル数/チャンク
    this.buf = new Int16Array(this.chunk); this.n = 0; this.pos = 0; this.last = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    // 線形補間で 16kHz へ（ratio==1 なら素通し）
    for (; this.pos < ch.length; this.pos += this.ratio) {
      const i = Math.floor(this.pos), f = this.pos - i;
      const a = i < 0 ? this.last : ch[i], b = ch[Math.min(i + 1, ch.length - 1)];
      const v = Math.max(-1, Math.min(1, a + (b - a) * f));
      this.buf[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      if (this.n === this.chunk) { this.port.postMessage(this.buf.buffer, [this.buf.buffer]); this.buf = new Int16Array(this.chunk); this.n = 0; }
    }
    this.pos -= ch.length; this.last = ch[ch.length - 1];
    return true;
  }
}
registerProcessor("pcm-processor", PcmProcessor);
