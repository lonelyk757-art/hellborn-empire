import type { Bot } from "grammy";
import { prisma } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { cmd } from "../lib/commands";
import { btn, say, screen } from "../lib/ui";
import { displayName, fmtDate, progressBar } from "../lib/util";
import { leaderboard, referralLink, referralStats } from "../services/referrals";
import { effectiveReferrals, findUserByRef } from "../services/users";
import { audit } from "../services/audit";
import { notifyUser } from "../services/outbox";
import type { BotContext } from "../lib/types";

export async function showReferrals(ctx: BotContext) {
  const u = ctx.dbUser!;
  const [stats, link, next, recent] = await Promise.all([
    referralStats(u.id), referralLink(ctx.api, u.referralCode),
    prisma.file.findFirst({ where: { isPublished: true, isAvailable: true, deletedAt: null, requiredReferrals: { gt: effectiveReferrals(u) } }, orderBy: { requiredReferrals: "asc" } }),
    prisma.referral.findMany({ where: { referrerId: u.id }, orderBy: { createdAt: "desc" }, take: 5, include: { referred: { include: { profile: true } } } }),
  ]);
  const lines = [
    "🕷 <b>REFERRAL NETWORK</b>", "",
    `✅ Valid: <b>${stats.valid}</b>${u.bonusReferrals ? ` (+${u.bonusReferrals} bonus)` : ""}   ⏳ Pending: <b>${stats.pending}</b>   ✖️ Rejected: <b>${stats.rejected}</b>`, "",
  ];
  if (next) lines.push(`🎯 Next unlock: <b>${escapeMarkup(next.title)}</b>\n${progressBar(effectiveReferrals(u), next.requiredReferrals)} ${effectiveReferrals(u)}/${next.requiredReferrals}`, "");
  if (recent.length) lines.push("<b>Recent</b>", ...recent.map((r) => `${r.status === "VALID" ? "✅" : r.status === "PENDING" ? "⏳" : "✖️"} ${escapeMarkup(displayName(r.referred))} · ${fmtDate(r.createdAt)}`), "");
  lines.push("A referral counts once the invited person is a <b>new, real account</b> and has joined the required channels.", "", `🔗 ${escapeMarkup(link)}`);
  return screen(ctx, lines.join("\n"), [
    [btn.url("📤 Share my link", `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("Join THE HELLBORN EMPIRE")}`)],
    [btn.cb("🏆 Leaderboard", "ref:lb"), btn.cb("⬅️ Menu", "menu:home")],
  ]);
}

async function showLeaderboard(ctx: BotContext) {
  const top = await leaderboard(10);
  const medals = ["🥇", "🥈", "🥉"];
  const body = top.length ? top.map((t) => `${medals[t.rank - 1] ?? `${t.rank}.`} ${escapeMarkup(t.name)} — <b>${t.count}</b>`).join("\n") : "<i>No referrals yet. Be the first.</i>";
  return screen(ctx, `🏆 <b>REFERRAL LEADERBOARD</b>\n\n${body}`, [[btn.cb("🕷 My referrals", "menu:referrals"), btn.cb("⬅️ Menu", "menu:home")]]);
}

export function register(bot: Bot<BotContext>) {
  cmd(bot, "referrals", { privateOnly: true }, (ctx) => showReferrals(ctx));
  cmd(bot, "leaderboard", {}, (ctx) => showLeaderboard(ctx));
  bot.callbackQuery("ref:lb", async (ctx) => { await ctx.answerCallbackQuery(); return showLeaderboard(ctx as BotContext); });

  cmd(bot, "addref", { perm: "REFERRALS", privateOnly: true }, async (ctx, args) => {
    const [ref = "", nRaw = ""] = args.split(/\s+/);
    const n = Number.parseInt(nRaw, 10);
    const target = await findUserByRef(ref);
    if (!target || !Number.isInteger(n) || n === 0 || Math.abs(n) > 1000) return say(ctx, "Usage: /addref &lt;user id|@username|code&gt; &lt;±count&gt;\nAdds (or subtracts) <b>bonus</b> referrals. Bonus referrals count toward file unlocks.");
    const newBonus = Math.max(0, target.bonusReferrals + n);
    await prisma.user.update({ where: { id: target.id }, data: { bonusReferrals: newBonus } });
    await audit({ actor: String(ctx.from!.id), userId: target.id, action: "REFERRAL_BONUS", metadata: { delta: n > 0 ? `+${n}` : `${n}` }, visible: true });
    if (n > 0) await notifyUser(target, "REFERRAL_BONUS", `🎁 An administrator granted you <b>${n}</b> bonus referral${n === 1 ? "" : "s"}!`);
    return say(ctx, `✅ ${escapeMarkup(displayName(target))}: bonus referrals now <b>${newBonus}</b> (total ${target.validReferralCount + newBonus}).`);
  });

  cmd(bot, "refstats", { perm: "REFERRALS", privateOnly: true }, async (ctx, ref) => {
    if (ref) {
      const u = await findUserByRef(ref);
      if (!u) return say(ctx, "User not found.");
      const s = await referralStats(u.id);
      const by = await prisma.referral.findUnique({ where: { referredId: u.id }, include: { referrer: { include: { profile: true } } } });
      return say(ctx, `🕷 <b>${escapeMarkup(displayName(u))}</b>\nValid ${s.valid} · Pending ${s.pending} · Rejected ${s.rejected} · Bonus ${u.bonusReferrals}\nReferred by: ${by ? `${escapeMarkup(displayName(by.referrer))} (${by.status}${by.rejectReason ? `: ${by.rejectReason}` : ""})` : "—"}`);
    }
    const [valid, pending, rejected, top] = await Promise.all([
      prisma.referral.count({ where: { status: "VALID" } }), prisma.referral.count({ where: { status: "PENDING" } }),
      prisma.referral.count({ where: { status: "REJECTED" } }), leaderboard(5),
    ]);
    return say(ctx, `🕷 <b>REFERRAL STATS</b>\nValid <b>${valid}</b> · Pending <b>${pending}</b> · Rejected <b>${rejected}</b>\n\n<b>Top 5</b>\n${top.map((t) => `${t.rank}. ${escapeMarkup(t.name)} — ${t.count}`).join("\n") || "—"}\n\nPer user: /refstats &lt;id|@username&gt;`);
  });
}
