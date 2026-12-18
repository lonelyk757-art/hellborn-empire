import { randomUUID } from "node:crypto";
import type { Bot } from "grammy";
import { prisma, type UserStatus } from "@hellborn/database";
import { DEFAULT_ADMIN_PERMISSIONS, PERMISSIONS, escapeMarkup, parsePermissions, type Permission } from "@hellborn/shared";
import { OWNER_ID, env } from "../config";
import { cmd, cb } from "../lib/commands";
import { argMarkup, btn, compose, messageMarkup, say, screen, sendComposed } from "../lib/ui";
import { displayName, fmtDate } from "../lib/util";
import { audit } from "../services/audit";
import { enqueue, enqueueBroadcast, batchProgress } from "../services/outbox";
import { findUserByRef } from "../services/users";
import { mediaOf } from "./emoji";
import type { BotContext, Rows } from "../lib/types";

// ───────────────────────── admin management (owner only) ─────────────────────────
async function setAdmin(ctx: BotContext, id: string, perms: Permission[], mode: "set" | "add" | "remove") {
  const existing = await prisma.admin.findUnique({ where: { telegramId: id } });
  const user = await prisma.user.findUnique({ where: { telegramId: id } });
  const current = new Set((existing?.permissions ?? []) as Permission[]);
  const next = mode === "set" ? new Set(perms) : mode === "add" ? new Set([...current, ...perms]) : new Set([...current].filter((p) => !perms.includes(p)));
  const permissions = [...next];
  const row = await prisma.admin.upsert({
    where: { telegramId: id }, update: { permissions, userId: user?.id ?? null },
    create: { telegramId: id, permissions, addedBy: String(ctx.from!.id), userId: user?.id ?? null },
  });
  await audit({ actor: String(ctx.from!.id), action: "ADMIN_PERMISSIONS", entityType: "Admin", entityId: row.id, metadata: { target: id, permissions } });
  if (user) await enqueue({ userId: user.id, chatId: id, kind: "ADMIN_CHANGE", markup: `🛡 Your staff permissions were updated: <b>${permissions.join(", ") || "none"}</b>.` });
  return { row, created: !existing, user };
}

function parseTarget(args: string): { id: string; rest: string } | null {
  const [id = "", ...rest] = args.split(/\s+/);
  return /^\d{5,}$/.test(id) ? { id, rest: rest.join(" ") } : null;
}

// ───────────────────────── moderation ─────────────────────────
async function moderate(ctx: BotContext, args: string, to: UserStatus, verb: string, allowedFrom: UserStatus[] | "any") {
  const [ref = "", ...why] = args.split(/\s+/);
  const reason = why.join(" ").trim() || null;
  const target = await findUserByRef(ref);
  if (!target) return say(ctx, `Usage: /${verb} &lt;user id|@username&gt;${to === "ACTIVE" ? "" : " [reason]"}`);
  if (target.telegramId === OWNER_ID) return say(ctx, "⛔ The owner cannot be moderated.");
  const targetIsAdmin = Boolean(await prisma.admin.findUnique({ where: { telegramId: target.telegramId } }));
  if (targetIsAdmin && !ctx.isOwner) return say(ctx, "⛔ Only the owner can moderate other administrators.");
  if (allowedFrom !== "any" && !allowedFrom.includes(target.status)) return say(ctx, `That account is ${target.status}; /${verb} doesn't apply.`);
  await prisma.user.update({ where: { id: target.id }, data: { status: to, statusReason: to === "ACTIVE" ? null : reason, statusChangedAt: new Date(), statusChangedBy: String(ctx.from!.id) } });
  await audit({ actor: String(ctx.from!.id), userId: target.id, action: "ACCOUNT_STATUS", entityType: "User", entityId: target.id, metadata: { status: to, reason }, visible: true });
  if (to !== "BANNED") {
    await enqueue({ userId: target.id, chatId: target.telegramId, kind: "ACCOUNT_STATUS", markup: to === "ACTIVE" ? "✅ Your account has been <b>restored</b>. Welcome back to the Empire." : `⛔ Your account was <b>${to.toLowerCase()}</b>.${reason ? `\nReason: ${escapeMarkup(reason)}` : ""}` });
  }
  return say(ctx, `${to === "ACTIVE" ? "✅" : "⛔"} ${escapeMarkup(displayName(target))} (<code>${target.telegramId}</code>) → <b>${to}</b>${reason ? ` — ${escapeMarkup(reason)}` : ""}`);
}

// ───────────────────────── stats ─────────────────────────
export async function statsText() {
  const week = new Date(Date.now() - 7 * 86_400_000);
  const [users, active, suspended, banned, terminated, files, unlocks, refValid, refPending, reqOpen, gwActive, groups, outbox, newToday] = await Promise.all([
    prisma.user.count(), prisma.user.count({ where: { lastSeenAt: { gt: week }, status: "ACTIVE" } }),
    prisma.user.count({ where: { status: "SUSPENDED" } }), prisma.user.count({ where: { status: "BANNED" } }), prisma.user.count({ where: { status: "TERMINATED" } }),
    prisma.file.count({ where: { deletedAt: null } }), prisma.fileUnlock.count(), prisma.referral.count({ where: { status: "VALID" } }), prisma.referral.count({ where: { status: "PENDING" } }),
    prisma.fileRequest.count({ where: { status: "OPEN" } }), prisma.giveaway.count({ where: { status: "ACTIVE" } }), prisma.telegramGroup.count({ where: { enabled: true } }),
    prisma.notification.count({ where: { status: "PENDING" } }), prisma.user.count({ where: { createdAt: { gt: new Date(Date.now() - 86_400_000) } } }),
  ]);
  return [
    "📊 <b>EMPIRE STATS</b>", "",
    `👥 Users: <b>${users}</b> (+${newToday} today) · active 7d: <b>${active}</b>`,
    `⛔ Suspended ${suspended} · Banned ${banned} · Terminated ${terminated}`,
    `📂 Files: <b>${files}</b> · unlocks: <b>${unlocks}</b>`,
    `🕷 Referrals: <b>${refValid}</b> valid · ${refPending} pending`,
    `📨 Open requests: <b>${reqOpen}</b> · 🎁 Active giveaways: <b>${gwActive}</b>`,
    `👥 Enabled groups: <b>${groups}</b> · 📬 Outbox queue: ${outbox}`,
  ].join("\n");
}

// ───────────────────────── broadcast ─────────────────────────
type Scope = "users" | "groups" | "all";
const SCOPES = ["users", "groups", "all"];

async function recipientCounts() {
  const [u, g] = await Promise.all([
    prisma.user.count({ where: { status: "ACTIVE", botBlocked: false } }),
    prisma.telegramGroup.count({ where: { enabled: true, botCanPost: true } }),
  ]);
  return { users: u, groups: g };
}

export function register(bot: Bot<BotContext>) {
  // ── owner-only admin management ──
  cmd(bot, "addadmin", { perm: "OWNER", privateOnly: true }, async (ctx, args) => {
    const t = parseTarget(args);
    if (!t) return say(ctx, `Usage: /addadmin &lt;telegram id&gt; [permissions|all]\nDefault: ${DEFAULT_ADMIN_PERMISSIONS.join(", ")}\nAll: ${PERMISSIONS.join(", ")}`);
    if (t.id === OWNER_ID) return say(ctx, "The owner already has every permission.");
    const p = t.rest ? parsePermissions(t.rest) : { perms: DEFAULT_ADMIN_PERMISSIONS, invalid: [] };
    if (p.invalid.length) return say(ctx, `Unknown permission: ${p.invalid.join(", ")}\nValid: ${PERMISSIONS.join(", ")}`);
    const r = await setAdmin(ctx, t.id, p.perms, "set");
    return say(ctx, `👑 ${r.created ? "Admin added" : "Admin updated"}: <code>${t.id}</code>\nPermissions: <b>${r.row.permissions.join(", ") || "none"}</b>${r.user ? "" : "\n<i>They haven't started the bot yet; permissions apply as soon as they do.</i>"}`);
  });

  cmd(bot, "removeadmin", { perm: "OWNER", privateOnly: true }, async (ctx, args) => {
    const t = parseTarget(args);
    if (!t) return say(ctx, "Usage: /removeadmin &lt;telegram id&gt;");
    const r = await prisma.admin.deleteMany({ where: { telegramId: t.id } });
    await audit({ actor: String(ctx.from!.id), action: "ADMIN_REMOVED", metadata: { target: t.id } });
    return say(ctx, r.count ? `✅ Admin removed: <code>${t.id}</code>` : "That user isn't an admin.");
  });

  cmd(bot, "admins", { perm: "ADMIN", privateOnly: true }, async (ctx) => {
    const list = await prisma.admin.findMany({ orderBy: { createdAt: "asc" }, include: { user: { include: { profile: true } } } });
    return say(ctx, `👑 <b>Owner</b>: <code>${OWNER_ID}</code>\n\n🛡 <b>Admins (${list.length})</b>\n${list.map((a) => `• ${a.user ? escapeMarkup(displayName(a.user)) : "—"} <code>${a.telegramId}</code>\n   ${a.permissions.join(", ") || "<i>no permissions</i>"}`).join("\n") || "<i>none</i>"}`);
  });

  cmd(bot, "promote", { perm: "OWNER", privateOnly: true }, async (ctx, args) => {
    const t = parseTarget(args);
    const p = t ? parsePermissions(t.rest) : null;
    if (!t || !p || !p.perms.length || p.invalid.length) return say(ctx, `Usage: /promote &lt;telegram id&gt; &lt;permissions|all&gt;\nAdds permissions (creating the admin if needed).\nValid: ${PERMISSIONS.join(", ")}`);
    if (t.id === OWNER_ID) return say(ctx, "The owner already has every permission.");
    const r = await setAdmin(ctx, t.id, p.perms, "add");
    return say(ctx, `⬆️ <code>${t.id}</code> now has: <b>${r.row.permissions.join(", ")}</b>`);
  });

  cmd(bot, "demote", { perm: "OWNER", privateOnly: true }, async (ctx, args) => {
    const t = parseTarget(args);
    if (!t) return say(ctx, "Usage: /demote &lt;telegram id&gt; [permissions]\nWith permissions: removes just those. Without: removes admin status entirely.");
    if (!t.rest) { const r = await prisma.admin.deleteMany({ where: { telegramId: t.id } }); await audit({ actor: String(ctx.from!.id), action: "ADMIN_REMOVED", metadata: { target: t.id } }); return say(ctx, r.count ? `⬇️ <code>${t.id}</code> is no longer an admin.` : "That user isn't an admin."); }
    const p = parsePermissions(t.rest);
    if (p.invalid.length || !p.perms.length) return say(ctx, `Unknown permission. Valid: ${PERMISSIONS.join(", ")}`);
    if (!(await prisma.admin.findUnique({ where: { telegramId: t.id } }))) return say(ctx, "That user isn't an admin.");
    const r = await setAdmin(ctx, t.id, p.perms, "remove");
    return say(ctx, `⬇️ <code>${t.id}</code> now has: <b>${r.row.permissions.join(", ") || "no permissions"}</b>`);
  });

  // ── panel & stats ──
  cmd(bot, "stats", { perm: "STATS", privateOnly: true }, async (ctx) => say(ctx, await statsText()));

  const panelRows = (): Rows => {
    const rows: Rows = [
      [btn.cb("📊 Stats", "adm:stats"), btn.cb("🛡 Admins", "adm:admins")],
      [btn.cb("👥 Groups", "grp:list"), btn.cb("🔒 Join gates", "adm:gates")],
      [btn.cb("📨 Requests", "rq:p:0"), btn.cb("🎁 Giveaways", "menu:giveaways")],
      [btn.cb("⚙️ Customization", "cfg:panel"), btn.cb("📂 Files", "f:l:0:-1")],
    ];
    if (env.WEB_APP_URL) rows.push([env.WEB_APP_URL.startsWith("https://") ? btn.web("🖥 Web dashboard", `${env.WEB_APP_URL}/admin`) : btn.url("🖥 Web dashboard", `${env.WEB_APP_URL}/admin`)]);
    return rows;
  };
  cmd(bot, "adminpanel", { perm: "ADMIN", privateOnly: true }, async (ctx) => say(ctx, `🛡 <b>ADMIN PANEL</b>\nYour permissions: <b>${ctx.isOwner ? "OWNER (all)" : [...ctx.perms].join(", ") || "none"}</b>\n\n${await statsText()}`, panelRows()));
  cb(bot, /^adm:stats$/, "STATS", async (ctx) => { await ctx.answerCallbackQuery(); return screen(ctx, await statsText(), [[btn.cb("⬅️ Panel", "adm:panel")]]); });
  cb(bot, /^adm:panel$/, "ADMIN", async (ctx) => { await ctx.answerCallbackQuery(); return screen(ctx, `🛡 <b>ADMIN PANEL</b>\n\n${await statsText()}`, panelRows()); });
  cb(bot, /^adm:admins$/, "ADMIN", async (ctx) => {
    await ctx.answerCallbackQuery();
    const list = await prisma.admin.findMany({ orderBy: { createdAt: "asc" } });
    return screen(ctx, `👑 Owner <code>${OWNER_ID}</code>\n\n${list.map((a) => `• <code>${a.telegramId}</code> — ${a.permissions.join(", ") || "none"}`).join("\n") || "<i>No other admins.</i>"}`, [[btn.cb("⬅️ Panel", "adm:panel")]]);
  });
  cb(bot, /^adm:gates$/, "GATES", async (ctx) => {
    await ctx.answerCallbackQuery();
    const g = await prisma.joinGate.findMany({ where: { isActive: true }, include: { group: true } });
    return screen(ctx, `🔒 <b>JOIN GATES</b>\n${g.map((x) => `• ${escapeMarkup(x.title ?? x.chatId)} ${x.group ? `[${escapeMarkup(x.group.title ?? "group")}]` : "[global]"}`).join("\n") || "<i>None.</i>"}\n\n/addjoingate · /removejoingate`, [[btn.cb("⬅️ Panel", "adm:panel")]]);
  });

  // ── user lookup & moderation ──
  cmd(bot, "userinfo", { perm: "USERS", privateOnly: true }, async (ctx, ref) => {
    const u = await findUserByRef(ref);
    if (!u) return say(ctx, "Usage: /userinfo &lt;telegram id | @username | referral code&gt;");
    const [unlocks, refs, pending, reqs, entries, wins, by, admin] = await Promise.all([
      prisma.fileUnlock.count({ where: { userId: u.id } }), prisma.referral.count({ where: { referrerId: u.id, status: "VALID" } }), prisma.referral.count({ where: { referrerId: u.id, status: "PENDING" } }),
      prisma.fileRequest.count({ where: { userId: u.id } }), prisma.giveawayEntry.count({ where: { userId: u.id } }), prisma.giveawayWinner.count({ where: { userId: u.id } }),
      prisma.referral.findUnique({ where: { referredId: u.id }, include: { referrer: true } }), prisma.admin.findUnique({ where: { telegramId: u.telegramId } }),
    ]);
    return say(ctx, [
      `👤 <b>${escapeMarkup(displayName(u))}</b> ${u.telegramUsername ? `@${u.telegramUsername}` : ""}`, `🆔 <code>${u.telegramId}</code> · code <code>${u.referralCode}</code>`,
      `🛡 Status: <b>${u.status}</b>${u.statusReason ? ` (${escapeMarkup(u.statusReason)})` : ""}${admin ? ` · ADMIN [${admin.permissions.join(",")}]` : ""}${u.telegramId === OWNER_ID ? " · OWNER" : ""}`,
      `📅 Joined ${fmtDate(u.createdAt)} · last seen ${fmtDate(u.lastSeenAt)}${u.isPremium ? " · ⭐ Premium" : ""}${u.botBlocked ? " · 🚫 blocked bot" : ""}`,
      `🕷 Referrals: ${refs} valid / ${pending} pending / +${u.bonusReferrals} bonus`, `🔗 Invited by: ${by ? `${escapeMarkup(by.referrer.firstName ?? by.referrer.telegramId)} (${by.status})` : "—"}`,
      `📂 Unlocks ${unlocks} · 📨 Requests ${reqs} · 🎟 Entries ${entries} · 🏆 Wins ${wins}`,
    ].join("\n"), [[btn.cb("⛔ Suspend", `mod:suspend:${u.telegramId}`), btn.cb("✅ Restore", `mod:restore:${u.telegramId}`)]]);
  });

  cmd(bot, "ban", { perm: "USERS", privateOnly: true }, (ctx, a) => moderate(ctx, a, "BANNED", "ban", "any"));
  cmd(bot, "unban", { perm: "USERS", privateOnly: true }, (ctx, a) => moderate(ctx, a, "ACTIVE", "unban", ["BANNED"]));
  cmd(bot, "suspend", { perm: "USERS", privateOnly: true }, (ctx, a) => moderate(ctx, a, "SUSPENDED", "suspend", "any"));
  cmd(bot, "terminate", { perm: "USERS", privateOnly: true }, (ctx, a) => moderate(ctx, a, "TERMINATED", "terminate", "any"));
  cmd(bot, "restore", { perm: "USERS", privateOnly: true }, (ctx, a) => moderate(ctx, a, "ACTIVE", "restore", ["SUSPENDED", "TERMINATED", "BANNED"]));
  cb(bot, /^mod:(suspend|restore):(\d+)$/, "USERS", async (ctx, m) => {
    await ctx.answerCallbackQuery();
    return m[1] === "suspend" ? moderate(ctx, `${m[2]} via panel`, "SUSPENDED", "suspend", "any") : moderate(ctx, m[2]!, "ACTIVE", "restore", ["SUSPENDED", "TERMINATED", "BANNED"]);
  });

  // ── broadcast with preview + confirmation ──
  cmd(bot, "broadcast", { perm: "BROADCAST", privateOnly: true, caption: true }, async (ctx, _args, media) => {
    let markup = argMarkup(ctx);
    let scope: Scope = "users";
    const first = markup.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (SCOPES.includes(first)) { scope = first as Scope; markup = markup.trim().slice(first.length).trim(); }
    const src = media && media.message_id !== ctx.message?.message_id ? media : undefined;
    if (!markup && src) markup = messageMarkup(src);
    const m = mediaOf(media);
    if (!markup) return say(ctx, "📢 <b>Broadcast</b>\n<code>/broadcast [users|groups|all] &lt;message&gt;</code>\nRich markup, {emoji:name} and {btn:Label|url} work. You can also reply to a message (photo/GIF/video + caption supported), or send media with the command as caption.\nYou'll get a preview and must confirm.");
    const c = await compose(markup, { name: "friend", first_name: "friend", username: "" });
    const counts = await recipientCounts();
    await prisma.messageTemplate.deleteMany({ where: { kind: "DRAFT", name: { startsWith: `draft:${ctx.from!.id}:` } } });
    const draft = await prisma.messageTemplate.create({ data: { name: `draft:${ctx.from!.id}:${scope}:${randomUUID().slice(0, 6)}`, kind: "DRAFT", body: markup, mediaType: m?.type, mediaFileId: m?.fileId, updatedBy: String(ctx.from!.id) } });
    await say(ctx, "👁 <b>Preview</b> (exactly what recipients will see):");
    await sendComposed(ctx.api, ctx.chat!.id, c, { media: m });
    const n = (scope === "users" || scope === "all" ? counts.users : 0) + (scope === "groups" || scope === "all" ? counts.groups : 0);
    return say(ctx, `${c.warnings.length ? `⚠️ ${c.warnings.map(escapeMarkup).join("\n⚠️ ")}\n\n` : ""}Send to <b>${scope}</b>: ${scope !== "groups" ? `${counts.users} users` : ""}${scope === "all" ? " + " : ""}${scope !== "users" ? `${counts.groups} groups` : ""} (<b>${n}</b> total)?`, [[btn.cb(`✅ Send to ${n}`, `bc:go:${draft.id}`), btn.cb("❌ Cancel", `bc:no:${draft.id}`)]]);
  });

  cb(bot, /^bc:no:(\w+)$/, "BROADCAST", async (ctx, m) => { await prisma.messageTemplate.deleteMany({ where: { id: m[1]!, kind: "DRAFT" } }); await ctx.answerCallbackQuery({ text: "Cancelled." }); return screen(ctx, "❌ Broadcast cancelled."); });
  cb(bot, /^bc:go:(\w+)$/, "BROADCAST", async (ctx, m) => {
    const draft = await prisma.messageTemplate.findFirst({ where: { id: m[1]!, kind: "DRAFT" } });
    if (!draft) return ctx.answerCallbackQuery({ text: "Draft expired or already sent.", show_alert: true });
    await prisma.messageTemplate.delete({ where: { id: draft.id } }); // claim: second tap finds nothing → no double send
    const scope = draft.name.split(":")[2] as Scope;
    const batchId = `bc:${randomUUID().slice(0, 8)}`;
    const c = await compose(draft.body, { name: "friend", first_name: "friend", username: "" });
    const media = draft.mediaFileId ? { type: draft.mediaType ?? "photo", fileId: draft.mediaFileId } : undefined;
    let queued = 0;
    if (scope === "users" || scope === "all") {
      const users = await prisma.user.findMany({ where: { status: "ACTIVE", botBlocked: false }, select: { id: true, telegramId: true } });
      queued += await enqueueBroadcast(users.map((u) => ({ chatId: u.telegramId, userId: u.id })), "BROADCAST", c, media, batchId);
    }
    if (scope === "groups" || scope === "all") {
      const groups = await prisma.telegramGroup.findMany({ where: { enabled: true, botCanPost: true } });
      queued += await enqueueBroadcast(groups.map((g) => ({ chatId: g.chatId })), "BROADCAST", c, media, batchId);
    }
    await audit({ actor: String(ctx.from!.id), action: "BROADCAST", metadata: { scope, queued, batchId } });
    await ctx.answerCallbackQuery({ text: "Queued ✅" });
    return screen(ctx, `📢 Broadcast queued to <b>${queued}</b> recipients.\nSending is rate-limited, retried on failure and survives restarts.`, [[btn.cb("🔄 Progress", `bc:st:${batchId}`)]]);
  });
  const progress = async (ctx: BotContext, batchId: string) => {
    const p = await batchProgress(batchId);
    const total = Object.values(p).reduce((a, b) => a + b, 0);
    return screen(ctx, `📢 <b>Broadcast progress</b>\n✅ Sent ${p["SENT"]}/${total}\n⏳ Pending ${(p["PENDING"] ?? 0) + (p["SENDING"] ?? 0)}\n❌ Failed ${p["FAILED"]} (blocked users, removed chats…)`, [[btn.cb("🔄 Refresh", `bc:st:${batchId}`)]]);
  };
  cb(bot, /^bc:st:(.+)$/, "BROADCAST", async (ctx, m) => { await ctx.answerCallbackQuery(); return progress(ctx, m[1]!); });
  cmd(bot, "broadcaststatus", { perm: "BROADCAST", privateOnly: true }, async (ctx, ref) => {
    const last = ref || (await prisma.notification.findFirst({ where: { batchId: { startsWith: "bc:" } }, orderBy: { createdAt: "desc" } }))?.batchId;
    return last ? progress(ctx, last) : say(ctx, "No broadcasts yet.");
  });
}
