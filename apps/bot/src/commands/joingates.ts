import type { Bot } from "grammy";
import { prisma } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { cmd, cb } from "../lib/commands";
import { btn, say, screen } from "../lib/ui";
import { audit } from "../services/audit";
import { checkMembership, forgetMembership, gateRows, gateText, gatesFor, missingGates } from "../services/gates";
import { tryValidateReferral } from "../services/referrals";
import { resolveGroup } from "../services/groups";
import { can } from "../lib/auth";
import type { BotContext } from "../lib/types";

async function runCheck(ctx: BotContext) {
  const u = ctx.dbUser!;
  const gates = await gatesFor();
  gates.forEach((g) => forgetMembership(g.chatId, String(ctx.from!.id)));   // force a fresh look
  const missing = await missingGates(ctx.api, String(ctx.from!.id));
  if (missing.length) return screen(ctx, gateText(missing), gateRows(missing));
  const validated = await tryValidateReferral(ctx.api, u.id);
  return screen(ctx, `✅ <b>All requirements met.</b>${gates.length ? "" : "\nThere are no join requirements right now."}${validated ? "\nYour referral was just validated for the person who invited you." : ""}`, [[btn.cb("⬅️ Menu", "menu:home")]]);
}

export function register(bot: Bot<BotContext>) {
  cmd(bot, "addjoingate", { perm: "GATES", privateOnly: true }, async (ctx, args) => {
    const [chat = "", ...rest] = args.split(/\s+/);
    const groupIdx = rest.findIndex((x) => x.toLowerCase() === "group");
    const groupRef = groupIdx >= 0 ? rest[groupIdx + 1] : undefined;
    const invite = rest.find((x) => /^https:\/\/t\.me\/\S+/i.test(x));
    if (!chat) return say(ctx, "🔒 <b>Add join gate</b>\n<code>/addjoingate &lt;@channel | chat id&gt; [https://t.me/invite] [group &lt;group chat id&gt;]</code>\nThe bot must be a member (admin for private channels) so it can verify membership. Add <code>group &lt;id&gt;</code> to require it only inside one registered group.");
    let info;
    try { info = await ctx.api.getChat(chat.startsWith("@") || /^-?\d+$/.test(chat) ? chat : `@${chat}`); }
    catch { return say(ctx, "❌ I can't see that chat. Add me to it first (as admin for private channels) and check the id/@username."); }
    if (info.type === "private") return say(ctx, "A gate must be a channel or group.");
    const chatId = String(info.id);
    const verify = await checkMembership(ctx.api, chatId, String(ctx.from!.id)).catch(() => "unverifiable");
    const group = groupRef ? await resolveGroup(groupRef) : null;
    if (groupRef && !group) return say(ctx, "That group isn't registered. Run /registergroup inside it first.");
    const title = "title" in info ? info.title : chatId;
    const inviteUrl = invite ?? ("username" in info && info.username ? `https://t.me/${info.username}` : null);
    const existing = await prisma.joinGate.findFirst({ where: { chatId, groupId: group?.id ?? null } });
    const gate = existing
      ? await prisma.joinGate.update({ where: { id: existing.id }, data: { title, inviteUrl, isActive: true } })
      : await prisma.joinGate.create({ data: { chatId, title, inviteUrl, groupId: group?.id ?? null } });
    await audit({ actor: String(ctx.from!.id), action: "GATE_ADDED", entityType: "JoinGate", entityId: gate.id, metadata: { chatId } });
    const warn = verify === "unverifiable" ? "\n⚠️ I can't read members of that chat — make me an admin there, otherwise this gate is skipped." : "";
    const noLink = inviteUrl ? "" : "\n⚠️ Private chat: pass an invite link so users get a Join button.";
    return say(ctx, `✅ Gate added: <b>${escapeMarkup(title)}</b>${group ? ` (only in ${escapeMarkup(group.title ?? group.chatId)})` : " (global)"}${warn}${noLink}`);
  });

  cmd(bot, "removejoingate", { perm: "GATES", privateOnly: true }, async (ctx, ref) => {
    if (!ref) return say(ctx, "Usage: /removejoingate &lt;chat id | @username&gt;");
    const r = await prisma.joinGate.deleteMany({ where: { OR: [{ chatId: ref }, { id: ref }, { title: ref }] } });
    await audit({ actor: String(ctx.from!.id), action: "GATE_REMOVED", metadata: { ref, count: r.count } });
    return say(ctx, r.count ? `✅ Removed ${r.count} gate${r.count === 1 ? "" : "s"}.` : "No gate matched.");
  });

  cmd(bot, "joingates", {}, async (ctx) => {
    const gates = await prisma.joinGate.findMany({ where: { isActive: true }, include: { group: true }, orderBy: { createdAt: "asc" } });
    if (!can(ctx, "GATES")) return say(ctx, gates.length ? "🔒 <b>Required channels</b>" : "There are no join requirements right now.", gates.filter((g) => g.inviteUrl && !g.groupId).map((g) => [btn.url(`➕ ${g.title ?? "Join"}`, g.inviteUrl!)]));
    const lines = await Promise.all(gates.map(async (g) => {
      const st = await checkMembership(ctx.api, g.chatId, String(ctx.from!.id));
      return `• <b>${escapeMarkup(g.title ?? g.chatId)}</b> <code>${g.chatId}</code> ${g.group ? `[group: ${escapeMarkup(g.group.title ?? "")}]` : "[global]"} ${st === "unverifiable" ? "⚠️ cannot verify" : "✅"}`;
    }));
    return say(ctx, `🔒 <b>JOIN GATES</b>\n${lines.join("\n") || "<i>None configured.</i>"}\n\nStaff bypass all gates.`);
  });

  cmd(bot, "checkjoin", { privateOnly: true }, (ctx) => runCheck(ctx));
  cb(bot, /^gate:check$/, undefined, async (ctx) => { await ctx.answerCallbackQuery({ text: "Checking…" }); return runCheck(ctx); });
}
