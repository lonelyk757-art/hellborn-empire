import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@hellborn/database";
import { loadWebEnv, signSession, verifyInitData } from "@hellborn/shared";

// Simple in-memory limiter (per instance). Put a CDN/WAF limiter in front for production.
const hits = new Map<string, number[]>();
const limited = (ip: string) => {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => t > now - 60_000);
  arr.push(now); hits.set(ip, arr);
  return arr.length > 20;
};

/**
 * Exchanges Telegram Mini App initData for a signed, httpOnly session cookie.
 * The Telegram user id is taken ONLY from the HMAC-verified initData — never from the client body.
 */
export async function POST(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (limited(ip)) return NextResponse.json({ error: "Too many attempts." }, { status: 429 });

  let env;
  try { env = loadWebEnv(); } catch { return NextResponse.json({ error: "Server is not configured." }, { status: 503 }); }

  const body = (await request.json().catch(() => null)) as { initData?: unknown } | null;
  if (typeof body?.initData !== "string") return NextResponse.json({ error: "Missing initData." }, { status: 400 });

  const verified = verifyInitData(body.initData, env.BOT_TOKEN);
  if (!verified) return NextResponse.json({ error: "Invalid or expired Telegram session." }, { status: 401 });

  const user = await prisma.user.findUnique({ where: { telegramId: String(verified.user.id) } });
  if (!user) return NextResponse.json({ error: "Start the bot first so your account exists." }, { status: 403 });
  if (user.status !== "ACTIVE") return NextResponse.json({ error: "Account is not active." }, { status: 403 });

  const exp = Math.floor(Date.now() / 1000) + 7 * 86_400;
  const res = NextResponse.json({ ok: true, user: { id: user.id, telegramId: user.telegramId } });
  res.cookies.set("hb_session", signSession({ uid: user.id, tg: user.telegramId, exp }, env.SESSION_SECRET), {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 7 * 86_400,
  });
  return res;
}
