import type { Api } from "grammy";
import { prisma, type JoinGate } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { log } from "../config";
import { can } from "../lib/auth";
import { btn, say, screen } from "../lib/ui";
import type { BotContext, Rows } from "../lib/types";

const memberCache = new Map<string, number>();
const MEMBER_TTL = 120_000;

export type MemberCheck = "member" | "not_member" | "unverifiable";

export async function checkMembership(api: Api, chatId: string, telegramId: string): Promise<MemberCheck> {
  const key = `${chatId}:${telegramId}`;
  const hit = memberCache.get(key);
  if (hit && Date.now() - hit < MEMBER_TTL) return "member";
  try {
    const m = await api.getChatMember(chatId, Number(telegramId));
    const ok = m.status === "creator" || m.status === "administrator" || m.status === "member" || (m.status === "restricted" && m.is_member);
    if (ok) { memberCache.set(key, Date.now()); return "member"; }
    return "not_member";
  } catch (err) {
    // Bot is not in the chat / not allowed to see members: cannot verify. Never lock users out because of an admin misconfiguration.
    log.warn("join gate unverifiable", { chatId, err });
    return "unverifiable";
  }
}

export async function gatesFor(groupDbId?: string): Promise<JoinGate[]> {
  return prisma.joinGate.findMany({
    where: { isActive: true, OR: [{ groupId: null }, ...(groupDbId ? [{ groupId: groupDbId }] : [])] },
    orderBy: { createdAt: "asc" },
  });
}

export async function missingGates(api: Api, telegramId: string, groupDbId?: string): Promise<JoinGate[]> {
  const gates = await gatesFor(groupDbId);
  const missing: JoinGate[] = [];
  for (const g of gates) if ((await checkMembership(api, g.chatId, telegramId)) === "not_member") missing.push(g);
  return missing;
}

export const forgetMembership = (chatId: string, telegramId: string) => memberCache.delete(`${chatId}:${telegramId}`);

export function gateRows(missing: JoinGate[]): Rows {
  const rows: Rows = missing.filter((g) => g.inviteUrl).map((g) => [btn.url(`➕ Join ${g.title ?? "channel"}`, g.inviteUrl!)]);
  rows.push([btn.cb("✅ I've joined — verify", "gate:check")]);
  return rows;
}

export function gateText(missing: JoinGate[]) {
  return `🔒 <b>Join required</b>\nTo continue, join ${missing.length > 1 ? "these" : "this"} first:\n\n${missing.map((g) => `• ${escapeMarkup(g.title ?? g.chatId)}`).join("\n")}\n\nThen tap <b>I've joined</b>.`;
}

/**
 * Returns true if the user may proceed. Staff bypass. When blocked, shows the join screen itself.
 * Passing the gates also validates any pending referral of this user.
 */
export async function enforceGates(ctx: BotContext, groupDbId?: string): Promise<boolean> {
  if (!ctx.from || !ctx.dbUser) return false;
  if (can(ctx, "ADMIN")) return true;
  const missing = await missingGates(ctx.api, String(ctx.from.id), groupDbId);
  if (!missing.length) {
    const { tryValidateReferral } = await import("./referrals"); // lazy: avoids import cycle
    await tryValidateReferral(ctx.api, ctx.dbUser.id);
    return true;
  }
  if (ctx.callbackQuery) await screen(ctx, gateText(missing), gateRows(missing));
  else await say(ctx, gateText(missing), gateRows(missing));
  return false;
}
