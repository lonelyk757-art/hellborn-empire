import { GrammyError, HttpError, type Bot, type NextFunction } from "grammy";
import { prisma } from "@hellborn/database";
import { PERMISSIONS, type Permission } from "@hellborn/shared";
import { OWNER_ID, log } from "../config";
import { ensureUser } from "../services/users";
import { audit } from "../services/audit";
import type { BotContext } from "../lib/types";

// ───────── anti-spam: sliding window per user ─────────
const WINDOW_MS = 10_000;
const MAX_IN_WINDOW = 12;
const hits = new Map<number, number[]>();
const muted = new Map<number, number>();
setInterval(() => { // keep memory bounded
  const cutoff = Date.now() - WINDOW_MS;
  for (const [k, v] of hits) if (!v.length || v[v.length - 1]! < cutoff) hits.delete(k);
  for (const [k, until] of muted) if (until < Date.now()) muted.delete(k);
}, 60_000).unref();

export async function rateLimit(ctx: BotContext, next: NextFunction) {
  const id = ctx.from?.id;
  if (!id || String(id) === OWNER_ID) return next();
  const now = Date.now();
  if ((muted.get(id) ?? 0) > now) {
    if (ctx.callbackQuery) await ctx.answerCallbackQuery().catch(() => null);
    return;
  }
  const arr = (hits.get(id) ?? []).filter((t) => t > now - WINDOW_MS);
  arr.push(now);
  hits.set(id, arr);
  if (arr.length > MAX_IN_WINDOW) {
    muted.set(id, now + 30_000);
    log.warn("user rate limited", { id });
    await ctx.reply?.("⏱ Easy there — too many actions. Try again in 30 seconds.").catch(() => null);
    return;
  }
  return next();
}

const lastNotice = new Map<number, number>();

/** Loads/creates the account, resolves admin permissions and enforces account status. */
export async function loadUser(ctx: BotContext, next: NextFunction) {
  const from = ctx.from;
  ctx.isOwner = false; ctx.perms = new Set<Permission>(); ctx.adminRow = null;
  if (!from || from.is_bot) return next();            // channel posts, bots: nothing to load
  const { user, isNew } = await ensureUser(from);
  ctx.dbUser = user;
  ctx.isNewUser = isNew;
  ctx.isOwner = String(from.id) === OWNER_ID;

  if (ctx.isOwner) {
    PERMISSIONS.forEach((p) => ctx.perms.add(p));
  } else {
    const admin = await prisma.admin.findUnique({ where: { telegramId: String(from.id) } });
    ctx.adminRow = admin;
    admin?.permissions.forEach((p) => PERMISSIONS.includes(p as Permission) && ctx.perms.add(p as Permission));
  }

  const staff = ctx.isOwner || Boolean(ctx.adminRow);
  if (user.status !== "ACTIVE" && !staff) {
    if (user.status !== "BANNED" && ctx.chat?.type === "private" && (lastNotice.get(from.id) ?? 0) < Date.now() - 60_000) {
      lastNotice.set(from.id, Date.now());
      const why = user.statusReason ? `\nReason: ${user.statusReason}` : "";
      const label = user.status === "TERMINATED" ? "terminated" : "suspended";
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: `⛔ Account ${label}.`, show_alert: true }).catch(() => null);
      else await ctx.reply(`⛔ Your account is ${label}.${why}\nContact an administrator if you think this is a mistake.`).catch(() => null);
    } else if (ctx.callbackQuery) {
      await ctx.answerCallbackQuery().catch(() => null);
    }
    return; // stop processing
  }
  return next();
}

/** Last-resort error handler: logs everything, tells the user something friendly, never crashes the process. */
export function installErrorHandler(bot: Bot<BotContext>) {
  bot.catch(async (err) => {
    const e = err.error;
    const ctx = err.ctx as BotContext;
    const meta = { update: ctx.update.update_id, from: ctx.from?.id, chat: ctx.chat?.id };
    if (e instanceof GrammyError) log.error("telegram api error", { ...meta, code: e.error_code, description: e.description, method: e.method });
    else if (e instanceof HttpError) log.error("network error talking to Telegram", { ...meta, err: e });
    else log.error("unhandled handler error", { ...meta, err: e instanceof Error ? e : new Error(String(e)) });
    void audit({ action: "ERROR", metadata: { ...meta, message: e instanceof Error ? e.message : String(e) } });
    try {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: "⚠️ Something went wrong. Please try again.", show_alert: true });
      else if (ctx.chat?.type === "private") await ctx.reply("⚠️ Something went wrong on our side. Please try again in a moment.");
    } catch { /* ignore */ }
  });
}
