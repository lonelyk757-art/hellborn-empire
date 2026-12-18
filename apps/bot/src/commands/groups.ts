import type { Bot } from "grammy";
import { prisma, type TelegramGroup } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { cmd, cb } from "../lib/commands";
import { can } from "../lib/auth";
import { argMarkup, btn, compose, say, screen, sendComposed } from "../lib/ui";
import { audit } from "../services/audit";
import { botCanPostFrom, refreshMemberCount, resolveGroup, upsertGroup } from "../services/groups";
import type { BotContext, Rows } from "../lib/types";

const welcomeThrottle = new Map<string, number>();

async function isGroupAdmin(ctx: BotContext): Promise<boolean> {
  if (can(ctx, "GROUPS")) return true;
  if (!ctx.chat || ctx.chat.type === "private" || !ctx.from) return false;
  const m = await ctx.api.getChatMember(ctx.chat.id, ctx.from.id).catch(() => null);
  return m?.status === "creator" || m?.status === "administrator";
}

const flag = (b: boolean) => (b ? "✅" : "⬜");
function groupPanel(g: TelegramGroup): { text: string; rows: Rows } {
  return {
    text: `👥 <b>${escapeMarkup(g.title ?? g.chatId)}</b>\n<code>${g.chatId}</code> · ${g.type.toLowerCase()}${g.memberCount ? ` · ${g.memberCount} members` : ""}\nBot can post: ${g.botCanPost ? "✅ yes" : "⚠️ no — make me an admin / allow messages"}`,
    rows: [
      [btn.cb(`${flag(g.enabled)} Enabled`, `grp:t:enabled:${g.id}`)],
      [btn.cb(`${flag(g.announceFiles)} File drops`, `grp:t:announceFiles:${g.id}`), btn.cb(`${flag(g.announceGiveaways)} Giveaways`, `grp:t:announceGiveaways:${g.id}`)],
      [btn.cb(`${flag(g.welcomeEnabled)} Welcome message`, `grp:t:welcomeEnabled:${g.id}`)],
    ],
  };
}

export function register(bot: Bot<BotContext>) {
  // Keep our view of every chat we're in up to date (and know whether we may post there).
  bot.on("my_chat_member", async (ctx) => {
    const { chat, new_chat_member: m } = ctx.myChatMember;
    if (chat.type === "private") {
      if (ctx.myChatMember.from && (m.status === "kicked" || m.status === "left")) {
        await prisma.user.updateMany({ where: { telegramId: String(ctx.myChatMember.from.id) }, data: { botBlocked: true } });
      }
      return;
    }
    const g = await upsertGroup(chat, botCanPostFrom(chat.type, m));
    if (g) { await refreshMemberCount(ctx.api, g.chatId); await audit({ action: "GROUP_STATUS", entityType: "TelegramGroup", entityId: g.id, metadata: { status: m.status } }); }
  });

  cmd(bot, "registergroup", {}, async (ctx) => {
    if (ctx.chat!.type === "private") return say(ctx, "Run /registergroup <b>inside</b> the group or channel you want to register (the bot must already be added).");
    if (!(await isGroupAdmin(ctx))) return ctx.reply("⛔ Only group admins or bot staff can register this chat.");
    const me = await ctx.api.getChatMember(ctx.chat!.id, ctx.me.id);
    const g = await upsertGroup(ctx.chat!, botCanPostFrom(ctx.chat!.type, me), { enable: true });
    await refreshMemberCount(ctx.api, String(ctx.chat!.id));
    await audit({ actor: String(ctx.from!.id), action: "GROUP_REGISTERED", entityType: "TelegramGroup", entityId: g!.id });
    return say(ctx, `✅ <b>${escapeMarkup(g!.title ?? "Group")}</b> registered and enabled.\nFile drops and giveaways will be announced here. Configure with /groupsettings.${g!.botCanPost ? "" : "\n⚠️ I can't post here yet — check my permissions."}`);
  });

  const toggleEnabled = (enabled: boolean) => async (ctx: BotContext, ref: string) => {
    const g = await resolveGroup(ref, ctx.chat?.id);
    if (!g) return say(ctx, `Usage: /${enabled ? "enablegroup" : "disablegroup"} [group chat id] (or run it inside the group)`);
    await prisma.telegramGroup.update({ where: { id: g.id }, data: { enabled } });
    await audit({ actor: String(ctx.from!.id), action: enabled ? "GROUP_ENABLED" : "GROUP_DISABLED", entityType: "TelegramGroup", entityId: g.id });
    return say(ctx, `${enabled ? "✅ Enabled" : "⏸ Disabled"}: <b>${escapeMarkup(g.title ?? g.chatId)}</b>`);
  };
  cmd(bot, "enablegroup", { perm: "GROUPS" }, toggleEnabled(true));
  cmd(bot, "disablegroup", { perm: "GROUPS" }, toggleEnabled(false));

  cmd(bot, "groups", { perm: "GROUPS", privateOnly: true }, async (ctx) => {
    const gs = await prisma.telegramGroup.findMany({ orderBy: { createdAt: "asc" } });
    if (!gs.length) return say(ctx, "No groups yet. Add me to a group/channel, then run /registergroup there.");
    return say(ctx, `👥 <b>GROUPS</b> (${gs.length})`, gs.map((g) => [btn.cb(`${g.enabled ? "🟢" : "⚪"} ${(g.title ?? g.chatId).slice(0, 38)}${g.botCanPost ? "" : " ⚠️"}`, `grp:v:${g.id}`)]));
  });

  cmd(bot, "groupsettings", { perm: "GROUPS" }, async (ctx, ref) => {
    const g = await resolveGroup(ref, ctx.chat?.id);
    if (!g) return say(ctx, "Run this inside a registered group, or: /groupsettings &lt;group chat id&gt;");
    const p = groupPanel(g);
    return say(ctx, p.text, p.rows);
  });

  cmd(bot, "groupstats", { perm: "GROUPS" }, async (ctx, ref) => {
    const g = await resolveGroup(ref, ctx.chat?.id);
    if (!g) return say(ctx, "Usage: /groupstats [group chat id] (or run inside the group)");
    const members = await refreshMemberCount(ctx.api, g.chatId);
    const [drops, gives, gates] = await Promise.all([
      prisma.activityLog.count({ where: { action: "FILE_ANNOUNCED", metadata: { path: ["groupId"], equals: g.id } } }),
      prisma.activityLog.count({ where: { action: "GIVEAWAY_ANNOUNCED", metadata: { path: ["chatId"], equals: g.chatId } } }),
      prisma.joinGate.count({ where: { groupId: g.id, isActive: true } }),
    ]);
    return say(ctx, `📊 <b>${escapeMarkup(g.title ?? g.chatId)}</b>\nMembers: <b>${members ?? g.memberCount ?? "?"}</b>\nFile drops announced: <b>${drops}</b>\nGiveaways announced: <b>${gives}</b>\nGroup-specific gates: <b>${gates}</b>\nLast announcement: ${g.lastAnnouncementAt?.toISOString().slice(0, 16).replace("T", " ") ?? "never"}\nEnabled: ${g.enabled} · Can post: ${g.botCanPost}`);
  });

  cmd(bot, "setgroupwelcome", {}, async (ctx) => {
    const g = await resolveGroup(undefined, ctx.chat?.id);
    if (!g || ctx.chat!.type === "private") return say(ctx, "Run /setgroupwelcome &lt;message&gt; inside a registered group. Variables: {user} {group}. Use <code>off</code> to disable.");
    if (!(await isGroupAdmin(ctx))) return ctx.reply("⛔ Group admins only.");
    const markup = argMarkup(ctx);
    if (!markup) return say(ctx, "Usage: /setgroupwelcome &lt;message&gt; · variables {user} {group} · rich markup & {emoji:name} supported · <code>off</code> disables.");
    if (markup.trim().toLowerCase() === "off") { await prisma.telegramGroup.update({ where: { id: g.id }, data: { welcomeEnabled: false } }); return say(ctx, "Welcome message disabled."); }
    const c = await compose(markup, { user: "Preview", group: g.title ?? "" });
    await prisma.telegramGroup.update({ where: { id: g.id }, data: { welcomeText: markup, welcomeEnabled: true } });
    await sendComposed(ctx.api, ctx.chat!.id, c);
    return say(ctx, `✅ Group welcome saved and enabled (preview above).${c.warnings.length ? `\n⚠️ ${c.warnings.map(escapeMarkup).join("\n⚠️ ")}` : ""}`);
  });

  bot.on("message:new_chat_members", async (ctx) => {
    const g = await prisma.telegramGroup.findUnique({ where: { chatId: String(ctx.chat.id) } });
    if (!g?.enabled || !g.welcomeEnabled || !g.welcomeText || !g.botCanPost) return;
    const last = welcomeThrottle.get(g.chatId) ?? 0;
    if (Date.now() - last < 8000) return; // join-spam protection
    welcomeThrottle.set(g.chatId, Date.now());
    const humans = ctx.message.new_chat_members.filter((m) => !m.is_bot);
    if (!humans.length) return;
    const names = humans.map((h) => h.first_name).join(", ");
    const c = await compose(g.welcomeText, { user: names, group: g.title ?? "" });
    await sendComposed(ctx.api, ctx.chat.id, c).catch(() => null);
  });

  cb(bot, /^grp:v:(\w+)$/, "GROUPS", async (ctx, m) => {
    await ctx.answerCallbackQuery();
    const g = await prisma.telegramGroup.findUnique({ where: { id: m[1]! } });
    if (!g) return;
    const p = groupPanel(g);
    return screen(ctx, p.text, [...p.rows, [btn.cb("⬅️ Groups", "grp:list")]]);
  });
  cb(bot, /^grp:list$/, "GROUPS", async (ctx) => {
    await ctx.answerCallbackQuery();
    const gs = await prisma.telegramGroup.findMany({ orderBy: { createdAt: "asc" } });
    return screen(ctx, `👥 <b>GROUPS</b> (${gs.length})`, gs.map((g) => [btn.cb(`${g.enabled ? "🟢" : "⚪"} ${(g.title ?? g.chatId).slice(0, 38)}`, `grp:v:${g.id}`)]));
  });
  cb(bot, /^grp:t:(enabled|announceFiles|announceGiveaways|welcomeEnabled):(\w+)$/, undefined, async (ctx, m) => {
    const g = await prisma.telegramGroup.findUnique({ where: { id: m[2]! } });
    if (!g) return ctx.answerCallbackQuery();
    const allowed = can(ctx, "GROUPS") || (await isGroupAdmin(ctx));
    if (!allowed) return ctx.answerCallbackQuery({ text: "⛔ Admins only.", show_alert: true });
    const field = m[1] as "enabled" | "announceFiles" | "announceGiveaways" | "welcomeEnabled";
    if (field === "welcomeEnabled" && !g.welcomeText) return ctx.answerCallbackQuery({ text: "Set a message first: /setgroupwelcome", show_alert: true });
    const updated = await prisma.telegramGroup.update({ where: { id: g.id }, data: { [field]: !g[field] } });
    await ctx.answerCallbackQuery({ text: `${field}: ${updated[field] ? "on" : "off"}` });
    const p = groupPanel(updated);
    return screen(ctx, p.text, ctx.chat?.type === "private" ? [...p.rows, [btn.cb("⬅️ Groups", "grp:list")]] : p.rows);
  });
}
