import type { Bot } from "grammy";
import { prisma } from "@hellborn/database";
import { escapeMarkup, formatDuration, parseDuration } from "@hellborn/shared";
import { cmd, cb } from "../lib/commands";
import { btn, say, screen } from "../lib/ui";
import { displayName, truncate } from "../lib/util";
import { missingGates } from "../services/gates";
import { tryValidateReferral } from "../services/referrals";
import { cancelGiveaway, createGiveaway, endGiveaway, joinGiveaway, resolveGiveaway } from "../services/giveaways";
import { resolveFile } from "./files";
import { can } from "../lib/auth";
import type { BotContext, Rows } from "../lib/types";

export async function showGiveaways(ctx: BotContext) {
  const live = await prisma.giveaway.findMany({ where: { status: "ACTIVE", endsAt: { gt: new Date() } }, orderBy: { endsAt: "asc" }, include: { file: true }, take: 8 });
  const rows: Rows = live.map((g) => [btn.cb(`🎁 #${g.number} · ${truncate(g.file.title, 26)} · ${formatDuration(g.endsAt.getTime() - Date.now())}`, `gw:v:${g.id}`)]);
  rows.push([btn.cb("🏆 Recent winners", "gw:hist"), btn.cb("⬅️ Menu", "menu:home")]);
  return screen(ctx, live.length ? "🎁 <b>ACTIVE GIVEAWAYS</b>\nTap one to see details and enter." : "🎁 <b>GIVEAWAYS</b>\n\n<i>No active giveaways right now.</i>", rows);
}

export function register(bot: Bot<BotContext>) {
  cmd(bot, "giveaway", { perm: "GIVEAWAYS" }, async (ctx, args) => {
    const [fileRef = "", winnersRaw = "", durRaw = "", ...title] = args.split(/\s+/);
    const file = await resolveFile(fileRef);
    const winners = Number.parseInt(winnersRaw, 10);
    const ms = parseDuration(durRaw);
    if (!file || !Number.isInteger(winners) || winners < 1 || winners > 100 || !ms || ms < 60_000 || ms > 30 * 86_400_000) {
      return say(ctx, "🎁 <b>Create giveaway</b>\n<code>/giveaway &lt;file id&gt; &lt;winners&gt; &lt;duration&gt; [title]</code>\nDuration examples: <code>30m</code>, <code>6h</code>, <code>2d</code>, <code>1d12h</code> (1 min – 30 days).\nRun it in a group to post the join button there; it is also posted to every enabled announcement group.");
    }
    const g = await createGiveaway(ctx.api, { by: String(ctx.from!.id), fileId: file.id, winners, durationMs: ms, title: title.join(" ") || undefined, originChatId: String(ctx.chat!.id) });
    return ctx.chat!.type === "private" ? say(ctx, `✅ Giveaway <b>#${g.number}</b> created and announced. Ends in ${formatDuration(ms)}.`) : undefined;
  });

  cmd(bot, "giveaways", {}, (ctx) => showGiveaways(ctx));

  cmd(bot, "endgiveaway", { perm: "GIVEAWAYS" }, async (ctx, ref) => {
    const g = await resolveGiveaway(ref.trim());
    if (!g) return say(ctx, "Usage: /endgiveaway &lt;giveaway #&gt;");
    const res = await endGiveaway(ctx.api, g.id, String(ctx.from!.id));
    if (!res) return say(ctx, "That giveaway is not active.");
    return say(ctx, `🏁 Giveaway <b>#${g.number}</b> ended — ${res.winners.length} winner${res.winners.length === 1 ? "" : "s"} selected and notified.`);
  });

  cmd(bot, "cancelgiveaway", { perm: "GIVEAWAYS" }, async (ctx, ref) => {
    const g = await resolveGiveaway(ref.trim());
    if (!g) return say(ctx, "Usage: /cancelgiveaway &lt;giveaway #&gt;");
    return say(ctx, (await cancelGiveaway(ctx.api, g.id, String(ctx.from!.id))) ? `🚫 Giveaway <b>#${g.number}</b> cancelled.` : "That giveaway is not active.");
  });

  cmd(bot, "giveawaystats", { perm: "GIVEAWAYS" }, async (ctx, ref) => {
    if (ref) {
      const g = await resolveGiveaway(ref.trim());
      if (!g) return say(ctx, "Giveaway not found.");
      const winners = await prisma.giveawayWinner.findMany({ where: { giveawayId: g.id }, include: { user: { include: { profile: true } } } });
      return say(ctx, `📊 <b>Giveaway #${g.number}</b> · ${g.status}\n📂 ${escapeMarkup(g.file.title)}\n🎟 Entries: ${g.entryCount}\n🏆 Winners (${winners.length}/${g.winnerCount}): ${winners.map((w) => escapeMarkup(displayName(w.user))).join(", ") || "—"}`);
    }
    const [active, ended, cancelled, entries, winners] = await Promise.all([
      prisma.giveaway.count({ where: { status: "ACTIVE" } }), prisma.giveaway.count({ where: { status: "ENDED" } }), prisma.giveaway.count({ where: { status: "CANCELLED" } }),
      prisma.giveawayEntry.count(), prisma.giveawayWinner.count(),
    ]);
    return say(ctx, `📊 <b>GIVEAWAY STATS</b>\nActive ${active} · Ended ${ended} · Cancelled ${cancelled}\nTotal entries ${entries} · Total winners ${winners}\nDetails: /giveawaystats &lt;#&gt;`);
  });

  cb(bot, /^gw:v:(\w+)$/, undefined, async (ctx, m) => {
    await ctx.answerCallbackQuery();
    const g = await prisma.giveaway.findUnique({ where: { id: m[1]! }, include: { file: true } });
    if (!g) return screen(ctx, "Giveaway not found.");
    const joined = await prisma.giveawayEntry.findUnique({ where: { giveawayId_userId: { giveawayId: g.id, userId: ctx.dbUser!.id } } });
    const rows: Rows = g.status === "ACTIVE" && !joined ? [[btn.cb("🎉 Join", `gw:join:${g.id}`)]] : [];
    rows.push([btn.cb("⬅️ Giveaways", "menu:giveaways")]);
    return screen(ctx, `🎁 <b>Giveaway #${g.number}</b> · ${g.status}\n📂 ${escapeMarkup(g.file.title)}\n👥 ${g.winnerCount} winner${g.winnerCount === 1 ? "" : "s"} · 🎟 ${g.entryCount} entries\n⏳ ${g.status === "ACTIVE" ? `ends in ${formatDuration(g.endsAt.getTime() - Date.now())}` : "closed"}${joined ? "\n\n✅ You're in!" : ""}`, rows);
  });

  cb(bot, /^gw:hist$/, undefined, async (ctx) => {
    await ctx.answerCallbackQuery();
    const done = await prisma.giveaway.findMany({ where: { status: "ENDED" }, orderBy: { endedAt: "desc" }, take: 5, include: { file: true, winners: { include: { user: { include: { profile: true } } } } } });
    const body = done.length ? done.map((g) => `<b>#${g.number}</b> ${escapeMarkup(truncate(g.file.title, 30))}\n🏆 ${g.winners.map((w) => escapeMarkup(displayName(w.user))).join(", ") || "no winners"}`).join("\n\n") : "<i>No finished giveaways yet.</i>";
    return screen(ctx, `🏆 <b>RECENT GIVEAWAYS</b>\n\n${body}`, [[btn.cb("⬅️ Giveaways", "menu:giveaways")]]);
  });

  cb(bot, /^gw:join:(\w+)$/, undefined, async (ctx, m) => {
    const inGroup = ctx.chat?.type !== "private";
    const grp = inGroup ? await prisma.telegramGroup.findUnique({ where: { chatId: String(ctx.chat!.id) } }) : null;
    if (!can(ctx, "ADMIN")) {
      const missing = await missingGates(ctx.api, String(ctx.from!.id), grp?.id);
      if (missing.length) return ctx.answerCallbackQuery({ text: `🔒 Join first: ${missing.map((g) => g.title ?? g.chatId).join(", ")} — then press again.`, show_alert: true });
    }
    await tryValidateReferral(ctx.api, ctx.dbUser!.id);
    const res = await joinGiveaway(m[1]!, ctx.dbUser!.id);
    const text = { joined: "🎉 You're in! Good luck.", already: "You're already entered ✅", closed: "This giveaway has closed.", inactive: "Your account can't enter." }[res];
    return ctx.answerCallbackQuery({ text, show_alert: res !== "joined" });
  });
}
