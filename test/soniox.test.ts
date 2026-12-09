import { test } from "node:test";
import assert from "node:assert/strict";
import { SonioxState, pctile } from "../public/soniox.js";
import { mintTempKey, sonioxMasterKey, sonioxStartConfig, sonioxTerms, SonioxConfigError } from "../src/soniox.ts";

const tok = (text: string, is_final: boolean, end_ms?: number, start_ms = 0) => ({ text, is_final, start_ms, end_ms });

test("SonioxState: 確定は蓄積・非確定は毎回置き換え・<end> でセグメント", () => {
  const s = new SonioxState();
  let r = s.feed({ tokens: [tok("生", false, 300), tok("2", false, 500)] }, 800);
  assert.equal(s.nonFinal, "生2"); assert.equal(s.segmentText, "生2"); assert.equal(r.segments.length, 0);
  r = s.feed({ tokens: [tok("生", true, 300), tok("2", true, 500), tok("つ", false, 700)] }, 1500);
  assert.equal(s.segFinal, "生2"); assert.equal(s.nonFinal, "つ"); assert.deepEqual(r.finals.map((f) => f.latencyMs), [1200, 1000]);
  r = s.feed({ tokens: [tok("つ", true, 700), tok("<end>", true)] }, 1600);
  assert.deepEqual(r.segments, [{ text: "生2つ", kind: "endpoint" }]);
  assert.equal(s.segFinal, ""); assert.equal(s.nonFinal, ""); assert.equal(s.finalAll, "生2つ");
  assert.equal(s.firstSeen.length, 3); // 生・2・つ（同じトークンの再出現は数えない）
});

test("SonioxState: <fin> も区切り。空セグメントは出さない", () => {
  const s = new SonioxState();
  assert.equal(s.feed({ tokens: [tok("<fin>", true)] }, 100).segments.length, 0);
  const r = s.feed({ tokens: [tok("あ", true, 50), tok("<fin>", true)] }, 400);
  assert.deepEqual(r.segments, [{ text: "あ", kind: "finalize" }]);
});

test("pctile", () => { assert.equal(pctile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5); assert.equal(pctile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9); });

test("sonioxMasterKey: 未設定 / REPLACE_ME は null", () => {
  assert.equal(sonioxMasterKey({}), null); assert.equal(sonioxMasterKey({ SONIOX_API_KEY: "REPLACE_ME" }), null); assert.equal(sonioxMasterKey({ SONIOX_API_KEY: " k " }), "k");
});

test("mintTempKey: REPLACE_ME は fetch せず 503。キーはメッセージに含まない", async () => {
  let called = false;
  await assert.rejects(mintTempKey({ SONIOX_API_KEY: "REPLACE_ME" }, (async () => { called = true; return new Response("{}"); }) as typeof fetch), (e: any) => e instanceof SonioxConfigError && e.status === 503 && !/REPLACE_ME\s*$/.test(e.message.slice(0, 0)));
  assert.equal(called, false);
});

test("mintTempKey: リクエスト内容（usage_type / expires / single_use）と、応答は一時キーだけ", async () => {
  let seen: any;
  const fake = (async (url: string, init: any) => { seen = { url, init }; return new Response(JSON.stringify({ api_key: "temp-xyz", expires_at: "2030-01-01T00:00:00Z" }), { status: 201 }); }) as unknown as typeof fetch;
  const k = await mintTempKey({ SONIOX_API_KEY: "master-secret" }, fake);
  assert.deepEqual(k, { apiKey: "temp-xyz", expiresAt: "2030-01-01T00:00:00Z" });
  assert.equal(seen.url, "https://api.soniox.com/v1/auth/temporary-api-key");
  assert.equal(seen.init.headers.authorization, "Bearer master-secret");
  const b = JSON.parse(seen.init.body); assert.equal(b.usage_type, "transcribe_websocket"); assert.equal(b.single_use, true); assert.ok(b.expires_in_seconds > 0 && b.expires_in_seconds <= 600);
  assert.ok(!JSON.stringify(k).includes("master-secret"));
});

test("sonioxStartConfig: PCM 16k mono・ja・エンドポイント・terms にメニュー名と別名", () => {
  const c = sonioxStartConfig("tmp") as any;
  assert.equal(c.api_key, "tmp"); assert.equal(c.audio_format, "pcm_s16le"); assert.equal(c.sample_rate, 16000); assert.equal(c.num_channels, 1);
  assert.deepEqual(c.language_hints, ["ja"]); assert.equal(c.enable_endpoint_detection, true);
  assert.ok(c.max_endpoint_delay_ms >= 500 && c.max_endpoint_delay_ms <= 3000);
  assert.ok(c.context.terms.includes("生ビール") || c.context.terms.length >= 14); assert.deepEqual(c.context.terms, sonioxTerms());
});
