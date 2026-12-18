import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export interface TelegramUser {
  id: number; first_name?: string; last_name?: string; username?: string;
  language_code?: string; is_premium?: boolean; photo_url?: string;
}
export interface VerifiedInitData { user: TelegramUser; authDate: number; startParam?: string; queryId?: string }

const safeEqualHex = (a: string, b: string) => {
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
};

/**
 * Validates Telegram Mini App `initData` (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).
 * The data-check-string MUST be joined with a real newline character.
 * Returns null on any failure — callers must never fall back to client-supplied ids.
 */
export function verifyInitData(initData: string, botToken: string, maxAgeSeconds = 86_400, now = Date.now()): VerifiedInitData | null {
  if (!initData || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(check).digest("hex");
  if (!safeEqualHex(expected, hash)) return null;
  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || authDate <= 0) return null;
  if (now / 1000 - authDate > maxAgeSeconds || authDate - now / 1000 > 300) return null;
  try {
    const user = JSON.parse(params.get("user") ?? "null") as TelegramUser | null;
    if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) return null;
    return { user, authDate, startParam: params.get("start_param") ?? undefined, queryId: params.get("query_id") ?? undefined };
  } catch { return null; }
}

/** Validates the Telegram Login Widget payload (for browsers outside Telegram). */
export function verifyLoginWidget(data: Record<string, string>, botToken: string, maxAgeSeconds = 86_400, now = Date.now()): TelegramUser | null {
  const { hash, ...rest } = data;
  if (!hash) return null;
  const check = Object.keys(rest).sort().map((k) => `${k}=${rest[k]}`).join("\n");
  const secret = createHash("sha256").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(check).digest("hex");
  if (!safeEqualHex(expected, hash)) return null;
  const authDate = Number(rest["auth_date"]);
  if (!Number.isFinite(authDate) || now / 1000 - authDate > maxAgeSeconds) return null;
  const id = Number(rest["id"]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return { id, first_name: rest["first_name"], last_name: rest["last_name"], username: rest["username"], photo_url: rest["photo_url"] };
}

// ───────── stateless signed session cookie (HMAC-SHA256) ─────────
export interface SessionPayload { uid: string; tg: string; exp: number }

const b64u = (b: Buffer) => b.toString("base64url");

export function signSession(payload: SessionPayload, secret: string): string {
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  return `${body}.${b64u(createHmac("sha256", secret).update(body).digest())}`;
}

export function verifySession(token: string | undefined, secret: string, now = Date.now()): SessionPayload | null {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  let given: Buffer;
  try { given = Buffer.from(sig, "base64url"); } catch { return null; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString()) as SessionPayload;
    return p.exp * 1000 > now && p.uid && p.tg ? p : null;
  } catch { return null; }
}
