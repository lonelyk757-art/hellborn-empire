import type { Bot } from "grammy";
import { prisma } from "@hellborn/database";
import { escapeMarkup, THEMES } from "@hellborn/shared";
import { cmd, cb } from "../lib/commands";
import { btn, compose, sendComposed, screen, say } from "../lib/ui";
import { displayName, fmtDate, isUniqueError, truncate } from "../lib/util";
import { audit } from "../services/audit";
import { effectiveReferrals } from "../services/users";
import { referralLink } from "../services/referrals";
import { extractMedia } from "../services/files";
import type { BotContext, Rows } from "../lib/types";

const profileRows = (): Rows => [
  [btn.cb("🪪 Profile", "acc:profile"), btn.cb("🕷 Referrals", "menu:referrals")],
  [btn.cb("📂 My files", "acc:files"), btn.cb("🕰 History", "acc:history")],
  [btn.cb("⚙️ Settings", "acc:settings"), btn.cb("⬅️ Menu", "menu:home")],
];

export async function showAccount(ctx: BotContext) {
  const u = ctx.dbUser!;
  const [unlocked, link] = await Promise.all([prisma.fileUnlock.count({ where: { userId: u.id } }), referralLink(ctx.api, u.referralCode)]);
  const bonus = u.bonusReferrals ? ` (+${u.bonusReferrals} bonus)` : "";
  const text = [
    `👤 <b>${escapeMarkup(displayName(u))}</b>${u.profile?.handle ? `  <code>@${u.profile.handle}</code>` : ""}`,
    `🆔 <code>${u.telegramId}</code>`, `📅 Member since <b>${fmtDate(u.createdAt)}</b>`,
    `🛡 Status: <b>${u.status}</b>`, "",
    `🕷 Valid referrals: <b>${u.validReferralCount}</b>${bonus}`, `🔓 Unlocked files: <b>${unlocked}</b>`, "",
    `🔗 Your referral link:\n${escapeMarkup(link)}`,
  ].join("\n");
  return screen(ctx, text, [...profileRows(), [btn.url("📤 Share my link", `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("Join THE HELLBORN EMPIRE")}`)]]);
}

async function showProfile(ctx: BotContext) {
  const u = ctx.dbUser!;
  const p = u.profile;
  const text = [
    `🪪 <b>${escapeMarkup(displayName(u))}</b>`, p?.handle ? `<code>@${p.handle}</code>` : "<i>No handle — /editprofile handle &lt;name&gt;</i>", "",
    p?.bio ? escapeMarkup(p.bio) : "<i>No bio yet — /editprofile bio &lt;text&gt;</i>", "",
    `🎨 Accent: ${p?.accentColor ?? "default"}`,
    `🖼 Wallpaper: ${p?.wallpaperFileId || p?.wallpaperUrl ? "set (shown on your website profile)" : "not set"}`,
    `🕷 Referrals: ${effectiveReferrals(u)}  ·  📅 ${fmtDate(u.createdAt)}`,
  ].join("\n");
  const c = await compose(text, {}, [[btn.cb("⬅️ Account", "menu:account")]]);
  if (ctx.callbackQuery) await ctx.answerCallbackQuery().catch(() => null);
  return sendComposed(ctx.api, ctx.chat!.id, c, p?.avatarFileId ? { media: { type: "photo", fileId: p.avatarFileId } } : {});
}

const LABELS: Record<string, (m: Record<string, unknown>) => string> = {
  ACCOUNT_CREATED: () => "🆕 Account created",
  PROFILE_UPDATED: (m) => `✏️ Profile updated (${m["field"] ?? "profile"})`,
  FILE_UNLOCKED: (m) => `🔓 Unlocked “${m["title"] ?? "a file"}”`,
  REFERRAL_JOINED: () => "🕷 Someone joined through your link",
  REFERRAL_VALID: () => "✅ A referral was validated",
  REQUEST_CREATED: (m) => `📨 Created request #${m["number"] ?? ""}`,
  REQUEST_REPLIED: () => "💬 Replied to a request",
  REQUEST_FULFILLED: () => "✅ A request was fulfilled",
  REQUEST_CANCELLED: () => "🚫 A request was cancelled",
  REQUEST_REMOVED: () => "🗑 A request was removed",
  GIVEAWAY_JOINED: () => "🎟 Entered a giveaway",
  GIVEAWAY_WON: () => "🏆 Won a giveaway",
  ACCOUNT_STATUS: (m) => `🛡 Account status → ${m["status"] ?? ""}`,
  REFERRAL_BONUS: (m) => `🎁 Bonus referrals ${m["delta"] ?? ""}`,
};

async function showHistory(ctx: BotContext) {
  const rows = await prisma.activityLog.findMany({ where: { userId: ctx.dbUser!.id, userVisible: true }, orderBy: { createdAt: "desc" }, take: 15 });
  const body = rows.length
    ? rows.map((r) => `<code>${fmtDate(r.createdAt)}</code> ${escapeMarkup((LABELS[r.action]?.((r.metadata ?? {}) as Record<string, unknown>)) ?? r.action)}`).join("\n")
    : "<i>Nothing yet.</i>";
  return screen(ctx, `🕰 <b>ACCOUNT HISTORY</b>\n\n${body}`, [[btn.cb("⬅️ Account", "menu:account")]]);
}

async function showMyFiles(ctx: BotContext) {
  const unlocks = await prisma.fileUnlock.findMany({ where: { userId: ctx.dbUser!.id, file: { deletedAt: null } }, include: { file: true }, orderBy: { createdAt: "desc" }, take: 20 });
  if (!unlocks.length) return screen(ctx, "📂 <b>MY FILES</b>\n\n<i>Your vault is empty. Browse /files and invite friends to unlock releases.</i>", [[btn.cb("📂 Browse files", "menu:files")], [btn.cb("⬅️ Account", "menu:account")]]);
  const rows: Rows = unlocks.map((x) => [btn.cb(`📥 ${truncate(x.file.title, 40)}`, `f:g:${x.fileId}`)]);
  rows.push([btn.cb("⬅️ Account", "menu:account")]);
  return screen(ctx, `📂 <b>MY FILES</b> (${unlocks.length})\nTap to receive a file again.`, rows);
}

const TOGGLES: Record<string, { field: "notifyReferrals" | "notifyFiles" | "notifyRequests"; label: string }> = {
  r: { field: "notifyReferrals", label: "🕷 Referral alerts" },
  f: { field: "notifyFiles", label: "📂 New file alerts" },
  q: { field: "notifyRequests", label: "📨 Request broadcasts" },
};

async function showSettings(ctx: BotContext) {
  const p = await prisma.userProfile.upsert({ where: { userId: ctx.dbUser!.id }, update: {}, create: { userId: ctx.dbUser!.id } });
  const rows: Rows = Object.entries(TOGGLES).map(([k, t]) => [btn.cb(`${p[t.field] ? "🔔" : "🔕"} ${t.label}`, `st:${k}`)]);
  rows.push([btn.cb("⬅️ Account", "menu:account")]);
  return screen(ctx, "⚙️ <b>SETTINGS</b>\nChoose which notifications you receive.\n\nProfile: /editprofile · Photo: /setprofilepic · Wallpaper: /setwallpaper", rows);
}

async function setField(ctx: BotContext, data: Record<string, unknown>, field: string) {
  await prisma.userProfile.upsert({ where: { userId: ctx.dbUser!.id }, update: data as never, create: { userId: ctx.dbUser!.id, ...data } as never });
  await audit({ userId: ctx.dbUser!.id, action: "PROFILE_UPDATED", metadata: { field }, visible: true });
}

export function register(bot: Bot<BotContext>) {
  cmd(bot, "account", { privateOnly: true }, (ctx) => showAccount(ctx));
  cmd(bot, "profile", { privateOnly: true }, (ctx) => showProfile(ctx));
  cmd(bot, "history", { privateOnly: true }, (ctx) => showHistory(ctx));
  cmd(bot, "settings", { privateOnly: true }, (ctx) => showSettings(ctx));
  cmd(bot, "myfiles", { privateOnly: true }, (ctx) => showMyFiles(ctx));

  cmd(bot, "editprofile", { privateOnly: true }, async (ctx, args) => {
    const [field, ...rest] = args.split(/\s+/);
    const value = rest.join(" ").trim();
    const usage = "✏️ <b>Edit profile</b>\n/editprofile name &lt;display name&gt;\n/editprofile handle &lt;a-z 0-9 _ , 3-24&gt;\n/editprofile bio &lt;up to 160 chars&gt;\n/editprofile accent &lt;#RRGGBB&gt;\n/editprofile clear &lt;bio|handle|accent&gt;";
    if (!field) return say(ctx, usage);
    switch (field.toLowerCase()) {
      case "name":
        if (value.length < 1 || value.length > 40) return say(ctx, "Display name must be 1–40 characters.");
        await setField(ctx, { displayName: value }, "name"); break;
      case "handle": {
        if (!/^[a-z0-9_]{3,24}$/i.test(value)) return say(ctx, "Handle: 3–24 letters, digits or underscores.");
        try { await setField(ctx, { handle: value.toLowerCase() }, "handle"); }
        catch (e) { if (isUniqueError(e)) return say(ctx, "That handle is taken."); throw e; }
        break;
      }
      case "bio":
        if (!value || value.length > 160) return say(ctx, "Bio must be 1–160 characters.");
        await setField(ctx, { bio: value }, "bio"); break;
      case "accent":
        if (!/^#[0-9a-f]{6}$/i.test(value)) return say(ctx, `Use a hex colour like ${THEMES.crimson.accent}`);
        await setField(ctx, { accentColor: value.toLowerCase() }, "accent"); break;
      case "clear": {
        const what = value.toLowerCase();
        if (!["bio", "handle", "accent"].includes(what)) return say(ctx, usage);
        await setField(ctx, { [what === "accent" ? "accentColor" : what]: null }, what); break;
      }
      default: return say(ctx, usage);
    }
    return say(ctx, "✅ Profile updated. See it with /profile");
  });

  cmd(bot, "setprofilepic", { privateOnly: true, caption: true }, async (ctx, _a, media) => {
    const m = extractMedia(media);
    if (m?.kind !== "PHOTO") return say(ctx, "Reply to a <b>photo</b> with /setprofilepic (or send a photo with that caption).");
    await setField(ctx, { avatarFileId: m.fileId }, "avatar");
    return say(ctx, "✅ Profile picture updated.");
  });

  cmd(bot, "setwallpaper", { privateOnly: true, caption: true }, async (ctx, args, media) => {
    const m = extractMedia(media);
    if (m?.kind === "PHOTO") {
      await setField(ctx, { wallpaperFileId: m.fileId, wallpaperUrl: null }, "wallpaper");
      return say(ctx, "✅ Wallpaper set. It appears on your website profile.");
    }
    if (/^https:\/\/[^\s]{4,480}$/i.test(args)) {
      await setField(ctx, { wallpaperUrl: args, wallpaperFileId: null }, "wallpaper");
      return say(ctx, "✅ Wallpaper URL saved.");
    }
    return say(ctx, "Reply to a <b>photo</b> with /setwallpaper, or use /setwallpaper https://your-image-url");
  });

  cmd(bot, "resetwallpaper", { privateOnly: true }, async (ctx) => {
    await setField(ctx, { wallpaperFileId: null, wallpaperUrl: null }, "wallpaper");
    return say(ctx, "✅ Wallpaper reset.");
  });

  cb(bot, /^acc:(\w+)$/, undefined, async (ctx, m) => {
    await ctx.answerCallbackQuery();
    if (m[1] === "profile") return showProfile(ctx);
    if (m[1] === "history") return showHistory(ctx);
    if (m[1] === "settings") return showSettings(ctx);
    if (m[1] === "files") return showMyFiles(ctx);
  });

  cb(bot, /^st:(\w)$/, undefined, async (ctx, m) => {
    const t = TOGGLES[m[1]!];
    if (!t) return ctx.answerCallbackQuery();
    const p = await prisma.userProfile.upsert({ where: { userId: ctx.dbUser!.id }, update: {}, create: { userId: ctx.dbUser!.id } });
    await prisma.userProfile.update({ where: { id: p.id }, data: { [t.field]: !p[t.field] } });
    await ctx.answerCallbackQuery({ text: `${t.label}: ${!p[t.field] ? "on" : "off"}` });
    return showSettings(ctx);
  });
}
