// Soniox リアルタイム ASR をオフラインで試す: order01.m4a を 1x で流し、トークン列・確定遅延・エンドポイントを記録し、
// エンドポイントごとのセグメントを cart パイプラインに通して最終カートを期待値と比べる。
//   node_modules/.bin/tsx scripts/asr-compare.ts [--audio data/test_audio/order01.m4a] [--speed 1] [--no-jev] [--verbose]
// SONIOX_API_KEY が未設定/REPLACE_ME のときは何も送らず明確に失敗する。キーは表示しない。
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { CONFIG } from "../src/config.ts";
import { loadDotenv } from "../src/env.ts";
import { envFromProcess } from "../src/jev.ts";
import { estimateCart } from "../src/cart.ts";
import { costUSD } from "../src/estimate.ts";
import { MENU } from "../src/menu.ts";
import { mintTempKey, sonioxMasterKey, sonioxStartConfig, SonioxConfigError } from "../src/soniox.ts";
import { SonioxState, pctile } from "../public/soniox.js";
import { CartEngine } from "../public/cart.js";

loadDotenv();
const { values: a } = parseArgs({ options: { audio: { type: "string", default: "data/test_audio/order01.m4a" }, speed: { type: "string", default: "1" }, "no-jev": { type: "boolean" }, verbose: { type: "boolean" }, raw: { type: "boolean" }, "no-finalize": { type: "boolean" }, "chunk-ms": { type: "string", default: "100" }, format: { type: "string", default: "auto" } } });

if (!sonioxMasterKey()) {
  console.error("SONIOX_API_KEY が未設定、または REPLACE_ME のままです。.env に本物のキーを入れてから再実行してください（scripts/set_soniox_key.sh）。何も送信していません。");
  process.exit(2);
}

interface Clock { endByte: number[]; endMs: number[]; durMs: number; base: number }
/**
 * m4a は moov が末尾(mdat が先)でストリーミングできず Soniox が decode error にする → ffmpeg なしで純JSの再パッケージ:
 * stsz/stco 相当（mdat 内に AAC フレームが連続）から ADTS AAC に包み直す。ASC は esds から取る。
 * 返す clock は ADTS 列の中でのバイト位置→音声時刻(ms)。
 */
function m4aToAdts(buf: Buffer): { adts: Buffer; clock: Clock } | null {
  try {
    const box = (b: Buffer, s: number, e: number, want: string): [number, number] | null => {
      for (let i = s; i + 8 <= e;) { let sz = b.readUInt32BE(i); const t = b.toString("latin1", i + 4, i + 8); let hdr = 8; if (sz === 1) { sz = Number(b.readBigUInt64BE(i + 8)); hdr = 16; } if (sz === 0) sz = e - i; if (t === want) return [i + hdr, i + sz]; i += sz; }
      return null;
    };
    const moov = box(buf, 0, buf.length, "moov")!;
    // トラックが複数ある（mdat 内でチャンクがインターリーブ）ので hdlr が soun のトラックを選び、stsc/stco でサンプル位置を引く
    let trak: [number, number] | null = null, mdia: [number, number] | null = null;
    for (let i = moov[0]; i + 8 <= moov[1];) {
      const sz = buf.readUInt32BE(i), t = buf.toString("latin1", i + 4, i + 8);
      if (t === "trak") { const m = box(buf, i + 8, i + sz, "mdia")!, h = box(buf, m[0], m[1], "hdlr")!; if (buf.toString("latin1", h[0] + 8, h[0] + 12) === "soun") { trak = [i + 8, i + sz]; mdia = m; break; } }
      i += sz;
    }
    if (!trak || !mdia) return null;
    const mdhd = box(buf, mdia[0], mdia[1], "mdhd")!, minf = box(buf, mdia[0], mdia[1], "minf")!, stbl = box(buf, minf[0], minf[1], "stbl")!;
    const ts = buf.readUInt32BE(mdhd[0] + 4 + 8 + (buf[mdhd[0]] === 1 ? 8 : 0));
    const stsz = box(buf, stbl[0], stbl[1], "stsz")!, stts = box(buf, stbl[0], stbl[1], "stts")!, stsd = box(buf, stbl[0], stbl[1], "stsd")!;
    const stsc = box(buf, stbl[0], stbl[1], "stsc")!, stco = box(buf, stbl[0], stbl[1], "stco"), co64 = box(buf, stbl[0], stbl[1], "co64");
    const n = buf.readUInt32BE(stsz[0] + 8), delta = buf.readUInt32BE(stts[0] + 12);
    const sizeOf = (i: number) => buf.readUInt32BE(stsz[0] + 12 + i * 4);
    const nChunks = buf.readUInt32BE((stco ?? co64)![0] + 4);
    const chunkOff = (c: number) => (stco ? buf.readUInt32BE(stco[0] + 8 + c * 4) : Number(buf.readBigUInt64BE(co64![0] + 8 + c * 8)));
    const nsc = buf.readUInt32BE(stsc[0] + 4), sc: { first: number; per: number }[] = [];
    for (let k = 0; k < nsc; k++) sc.push({ first: buf.readUInt32BE(stsc[0] + 8 + k * 12), per: buf.readUInt32BE(stsc[0] + 12 + k * 12) });
    const offs: number[] = []; let si = 0;
    for (let c = 0; c < nChunks && si < n; c++) {
      let per = sc[0]!.per; for (const e of sc) if (e.first <= c + 1) per = e.per;
      let o = chunkOff(c); for (let k = 0; k < per && si < n; k++, si++) { offs.push(o); o += sizeOf(si); }
    }
    // stsd: version/flags(4) entry_count(4) → mp4a エントリ: box header(8) + 28 バイトの audio sample entry 固定部 → 子ボックスに esds
    const mp4a = box(buf, stsd[0] + 8, stsd[1], "mp4a")!;
    const esds = box(buf, mp4a[0] + 28, mp4a[1], "esds")!;
    // esds: version/flags(4) → descriptors（tag, 可変長 size）。tag 0x05 (DecSpecificInfo) が ASC
    let p = esds[0] + 4, asc: Buffer | null = null;
    const readLen = () => { let l = 0; for (let k = 0; k < 4; k++) { const b = buf[p++]!; l = (l << 7) | (b & 0x7f); if (!(b & 0x80)) break; } return l; };
    while (p < esds[1] && !asc) {
      const tag = buf[p++]!, len = readLen();
      if (tag === 0x03) p += 3; else if (tag === 0x04) p += 13; else if (tag === 0x05) { asc = buf.subarray(p, p + len); } else p += len;
    }
    if (!asc) return null;
    const aot = asc[0]! >> 3, fi = ((asc[0]! & 7) << 1) | (asc[1]! >> 7), ch = (asc[1]! >> 3) & 15;
    const parts: Buffer[] = [], endByte: number[] = [], endMs: number[] = []; let out = 0;
    for (let i = 0; i < n; i++) {
      const sz = sizeOf(i), len = sz + 7, h = Buffer.alloc(7);
      h[0] = 0xff; h[1] = 0xf1; h[2] = ((aot - 1) << 6) | (fi << 2) | (ch >> 2); h[3] = ((ch & 3) << 6) | (len >> 11); h[4] = (len >> 3) & 0xff; h[5] = ((len & 7) << 5) | 0x1f; h[6] = 0xfc;
      parts.push(h, buf.subarray(offs[i]!, offs[i]! + sz)); out += len;
      endByte.push(out); endMs.push(((i + 1) * delta * 1000) / ts);
    }
    return { adts: Buffer.concat(parts), clock: { endByte, endMs, durMs: endMs[endMs.length - 1]!, base: 0 } };
  } catch { return null; }
}

async function main() {
  const file = a.audio!, raw = readFileSync(file), speed = Number(a.speed);
  const meta = JSON.parse(readFileSync(file.replace(/\.[^.]+$/, ".json"), "utf8")) as { transcript: string; expected: { id: string; qty: number }[] };
  const conv = /\.(m4a|mp4)$/i.test(file) && !a.raw ? m4aToAdts(raw) : null;
  const buf = conv?.adts ?? raw, clock: Clock | null = conv?.clock ?? null; // clock: 送ったバイト位置→音声時刻
  const durMs = clock?.durMs ?? NaN;
  console.log(`audio ${basename(file)} ${raw.length} bytes${conv ? ` → ADTS AAC ${buf.length} bytes (純JSで再パッケージ)` : ""}${clock ? `, ${(durMs / 1000).toFixed(2)}s` : " (長さ不明: 一定レート仮定)"}; speed ${speed}x; format=${a.format}`);

  const tk = await mintTempKey();
  const cfg = sonioxStartConfig(tk.apiKey); cfg.audio_format = a.format;
  if (a.format !== "auto") { cfg.sample_rate = 16000; cfg.num_channels = 1; } else { delete cfg.sample_rate; delete cfg.num_channels; }
  const state = new SonioxState();
  const log: { arrMs: number; audioMs: number; tok: string }[] = [];
  const msgs: { arrMs: number; audioMs: number; segText: string; segs: string[] }[] = [];
  const endpoints: { arrMs: number; audioMs: number; text: string }[] = [];
  const segs: { text: string; arrMs: number }[] = [];
  let t0 = 0, sentBytes = 0, sentMs = 0, finished = false, err = "";
  const audioNow = () => Math.min(sentMs, durMs || Infinity); // 送り終えたぶんの音声時刻

  const ws = new WebSocket(CONFIG.SONIOX_WS_URL);
  ws.binaryType = "arraybuffer";
  const opened = new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("WebSocket 接続エラー")); });
  const done = new Promise<void>((res) => { ws.onclose = () => { finished = true; res(); }; });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    const arrMs = performance.now() - t0, am = audioNow();
    if (m.error_code) { err = `${m.error_code}: ${m.error_message}`; return; }
    const r = state.feed(m, am);
    for (const t of m.tokens ?? []) if (t.is_final) log.push({ arrMs, audioMs: am, tok: t.text + (typeof t.end_ms === "number" ? `@${t.end_ms}` : "") });
    for (const s of r.segments) { endpoints.push({ arrMs, audioMs: am, text: s.text }); segs.push({ text: s.text, arrMs }); }
    msgs.push({ arrMs, audioMs: am, segText: state.segmentText, segs: r.segments.map((x) => x.text) });
    if (a.verbose) console.log(`  t=${arrMs.toFixed(0)}ms audio=${am.toFixed(0)}ms final+="${r.finals.map((x) => x.text).join("")}" nonfinal="${state.nonFinal}"${r.segments.length ? "  <<ENDPOINT>>" : ""}`);
  };
  await opened;
  ws.send(JSON.stringify(cfg));
  t0 = performance.now();
  // 非確定テキストが STABLE ms 変化しなければ finalize を送って区切る（ブラウザと同じ）
  const stableMs = a["no-finalize"] ? null : CONFIG.SONIOX_FINALIZE_STABLE_MS;
  let lastSeg = "", lastChange = 0, finalizes = 0; const finAt: number[] = [];
  const finTimer = stableMs == null ? null : setInterval(() => {
    if (state.segmentText !== lastSeg) { lastSeg = state.segmentText; lastChange = performance.now(); return; }
    if (state.nonFinal.trim() && (!CONFIG.SONIOX_FINALIZE_NEED_PUNCT || /[、。，．！？!?,.]\s*$/.test(state.nonFinal)) && lastChange && performance.now() - lastChange >= stableMs && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ type: "finalize" })); finalizes++; finAt.push(Math.round(audioNow())); lastChange = 0; }
  }, 25);
  // 1x 送信: 100ms 分ずつ。バイト位置 = 時刻に対応する frame 境界
  const step = Number(a["chunk-ms"]);
  const total = buf.length;
  let pos = 0;
  const startWall = performance.now();
  for (let ms = step; ; ms += step) {
    const target = clock ? Math.min(ms, clock.durMs) : ms;
    let end: number;
    if (clock) { let lo = 0, hi = clock.endMs.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (clock.endMs[mid] >= target - 1e-6) hi = mid; else lo = mid + 1; } end = clock.endByte[lo]! + clock.base; if (target >= clock.durMs) end = total; }
    else end = Math.min(total, Math.round((total * ms) / 14000));
    const wait = startWall + ms / speed - performance.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (end > pos) { ws.send(new Uint8Array(buf.subarray(pos, end))); sentBytes += end - pos; pos = end; }
    sentMs = target;
    if (pos >= total) break;
  }
  const sendEndWall = performance.now() - t0;
  void finTimer;
  ws.send(""); // 空テキストフレーム = 入力終了
  await Promise.race([done, new Promise((r) => setTimeout(r, 15000))]);
  if (finTimer) clearInterval(finTimer);
  if (err) { console.error("Soniox エラー:", err); process.exit(1); }
  console.log(`stream: sent ${sentBytes} bytes in ${(sendEndWall / 1000).toFixed(2)}s; messages ${msgs.length}; finished=${finished}`);

  // --- 結果 ---
  console.log("\n=== transcript ===");
  console.log("expected spoken:", meta.transcript);
  console.log("soniox final   :", state.finalAll);
  const lats = state.lat.map((x) => x.latencyMs);
  console.log("\n=== final-token latency (final arrival audio-clock − token end_ms) ===");
  if (lats.length) console.log(`tokens ${lats.length}  median ${Math.round(pctile(lats, 0.5))}ms  p90 ${Math.round(pctile(lats, 0.9))}ms  min ${Math.round(Math.min(...lats))}  max ${Math.round(Math.max(...lats))}`);
  const fs = state.firstSeen;
  if (fs.length) console.log(`first-appearance (as non-final) latency: tokens ${fs.length}  median ${Math.round(pctile(fs, 0.5))}ms  p90 ${Math.round(pctile(fs, 0.9))}ms`);
  console.log("per token:", state.lat.map((x) => `${x.text}(${Math.round(x.latencyMs)})`).join(" "));
  console.log("\n=== endpoints (<end>) ===");
  for (const e of endpoints) console.log(`  audio ${Math.round(e.audioMs)}ms (wall ${Math.round(e.arrMs)}ms): 「${e.text}」`);
  if (stableMs != null) console.log(`  finalize を ${finalizes} 回送信（非確定が ${stableMs}ms 変化しなかった時点。音声時刻 ${finAt.join(", ")}ms）`);
  console.log(`  endpoint count ${state.boundaries.filter((b) => b.kind === "endpoint").length}, finalize ${state.boundaries.filter((b) => b.kind === "finalize").length}`);
  const lastTokEnd = Math.max(...state.lat.map((x) => x.endMs), 0);
  const ep = endpoints.at(-1);
  if (ep) console.log(`  last token end ${lastTokEnd}ms; final endpoint at audio ${Math.round(ep.audioMs)}ms (+${Math.round(ep.audioMs - lastTokEnd)}ms after last token end)`);

  // --- cart ---
  const segTexts = segs.map((s) => s.text);
  if (state.segFinal.trim()) segTexts.push(state.segFinal); // 末尾に区切りが無かった残り
  console.log("\n=== cart on soniox segments ===");
  console.log("endpoint segments:", JSON.stringify(segTexts));
  if (a["no-jev"]) return;
  const env = envFromProcess();
  const exp = new Map(meta.expected.map((e) => [e.id, e.qty]));
  const name = (id: string) => MENU.find((m) => m.id === id)?.name ?? id;
  const fmtCart = (c: Map<string, number>) => [...c].map(([id, q]) => `${name(id)}${q}`).join(", ") || "(empty)";
  let cost = 0, live = 0, reqs = 0;
  /** 記録したメッセージを仮想時計で再生して CartEngine に流す。mode=endpoint: <end> のセグメントだけ(投機・早期確定なし) / early: ブラウザと同じ（投機＋STABLE_MS 早期確定） */
  const replay = async (mode: "endpoint" | "early") => {
    const sent: any[] = [], arrs: { t: number; id: number; ans: any }[] = [];
    const eng = new CartEngine({ ...CONFIG }, (r: any) => sent.push(r));
    eng.speculate = mode === "early"; eng.earlyOn = mode === "early"; eng.wordSpec = mode === "early";
    let now = 0, k = 0, n = 0;
    const evs = msgs.map((m) => ({ t: m.arrMs, m }));
    const drain = async () => { while (sent.length) { const r = sent.shift(); const est = await estimateCart(r.cart, r.processed, r.text, env, { cache: true }); n++; reqs++; cost += costUSD(est.usage); if (!est.cached) live += costUSD(est.usage); arrs.push({ t: now + est.latencyMs, id: r.id, ans: est.ans }); } };
    for (let g = 0; g < 5000 && (k < evs.length || arrs.length || eng.nextWake() != null); g++) {
      const nf = k < evs.length ? evs[k]!.t : Infinity, wk = eng.nextWake() ?? Infinity;
      let ai = -1; for (let i = 0; i < arrs.length; i++) if (ai < 0 || arrs[i]!.t < arrs[ai]!.t) ai = i;
      const na = ai >= 0 ? arrs[ai]!.t : Infinity;
      now = Math.max(now, Math.min(nf, na, wk));
      if (wk <= nf && wk <= na) eng.tick(now);
      else if (na <= nf) { const x = arrs.splice(ai, 1)[0]!; eng.onResponse(x.id, x.ans, now); }
      else { const e = evs[k++]!; for (const t of e.m.segs) eng.addSegment(t, now); if (e.m.segText) eng.onInterim(e.m.segText, now); }
      eng.tick(now); await drain();
    }
    if (state.segFinal.trim()) { eng.addSegment(state.segFinal, now); await drain(); for (let g = 0; g < 50 && arrs.length; g++) { const x = arrs.splice(0, 1)[0]!; eng.onResponse(x.id, x.ans, now = Math.max(now, x.t)); await drain(); } }
    console.log(`\n--- ${mode === "endpoint" ? "endpoint のみ（投機・早期確定なし）" : "投機＋早期確定（ブラウザ既定）"}: jev ${n} requests ---`);
    for (const ev of eng.events) console.log(`  wall ${Math.round(ev.t)}ms ${ev.rollback ? "ROLLBACK" : ev.early ? "early" : ev.viaSpec ? "spec" : "normal"} 「${ev.text.trim()}」 => ${fmtCart(ev.cart)}`);
    const got = new Map<string, number>(eng.cart), ok = got.size === exp.size && [...exp].every(([id, q]) => got.get(id) === q);
    console.log("final cart   :", fmtCart(got));
    console.log(ok ? "RESULT: MATCH" : "RESULT: MISMATCH");
    return ok;
  };
  await replay("endpoint");
  await replay("early");
  console.log("\nexpected cart:", fmtCart(exp));
  console.log(`jev total: ${reqs} requests, est. $${cost.toFixed(5)} (uncached $${live.toFixed(5)})`);
}
main().catch((e) => { console.error(e instanceof SonioxConfigError ? e.message : String(e?.message ?? e)); process.exit(1); });
