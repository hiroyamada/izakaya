// Soniox 連携のサーバー側ヘルパー。長期キー (.env の SONIOX_API_KEY) はここから外へ出さない（ログにも出さない）。
import { CONFIG } from "./config.ts";
import { MENU } from "./menu.ts";
import { buildStartConfig } from "../public/soniox.js";

export class SonioxConfigError extends Error { constructor(msg: string, public status = 503) { super(msg); } }

/** 長期キー。未設定 / REPLACE_ME なら null */
export function sonioxMasterKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const k = (env.SONIOX_API_KEY ?? "").trim();
  return !k || k === "REPLACE_ME" ? null : k;
}

/** 括弧つきの表示名を話し言葉に直す: 「もも貴族焼（たれ）」→「もも貴族焼 たれ」。括弧内が別名として既にあれば本体だけ（「砂ずり（砂肝）」→「砂ずり」） */
export function spokenName(name: string, aliases: string[] = []): string {
  const m = name.match(/^(.*?)[（(](.*?)[）)]\s*$/);
  if (!m) return name;
  const [, base, inner] = m as unknown as [string, string, string];
  return aliases.includes(inner) ? base.trim() : `${base.trim()} ${inner.trim()}`;
}

/** context.terms: メニュー名（話し言葉）＋別名（重複除去）。 */
export function sonioxTerms(): string[] {
  return [...new Set(MENU.flatMap((m) => [spokenName(m.name, m.aliases), ...m.aliases]).map((t) => t.trim()).filter(Boolean))];
}

export interface TempKey { apiKey: string; expiresAt: string }

/** 一時キーを発行する（バックエンドからのみ。ブラウザには一時キーだけ返す） */
export async function mintTempKey(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Promise<TempKey> {
  const master = sonioxMasterKey(env);
  if (!master) throw new SonioxConfigError("SONIOX_API_KEY が未設定です（.env に本物のキーを入れてください。REPLACE_ME のままでは使えません）", 503);
  const r = await fetchImpl("https://api.soniox.com/v1/auth/temporary-api-key", {
    method: "POST",
    headers: { authorization: `Bearer ${master}`, "content-type": "application/json" },
    body: JSON.stringify({ usage_type: "transcribe_websocket", expires_in_seconds: CONFIG.SONIOX_KEY_TTL_S, single_use: true, max_session_duration_seconds: CONFIG.SONIOX_MAX_SESSION_S }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new SonioxConfigError(`Soniox の一時キー発行に失敗しました (HTTP ${r.status})`, r.status === 401 || r.status === 403 ? 502 : 502);
  const d = (await r.json()) as { api_key?: string; expires_at?: string };
  if (!d.api_key) throw new SonioxConfigError("Soniox の応答に api_key がありません", 502);
  return { apiKey: d.api_key, expiresAt: d.expires_at ?? "" };
}

/** 最初に送る設定メッセージ（api_key は一時キー）。ブラウザと共通の public/soniox.js の実装 */
export function sonioxStartConfig(apiKey: string, C: typeof CONFIG = CONFIG): Record<string, unknown> {
  return buildStartConfig(apiKey, C, sonioxTerms());
}
