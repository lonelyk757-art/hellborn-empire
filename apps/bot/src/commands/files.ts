import type { Bot } from "grammy";
import type { Message } from "grammy/types";
import { prisma, type File } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { cmd, cb } from "../lib/commands";
import { isStaff } from "../lib/auth";
import { btn, compose, sendComposed, say, screen } from "../lib/ui";
import { shortId, progressBar, truncate, clamp, formatBytes } from "../lib/util";
import { enforceGates } from "../services/gates";
import { backupToStorage, extractMedia, checkAccess, deliverFile, fileCard, fileLine, announceTargets, visibleFile } from "../services/files";
import { enqueue, enqueueBroadcast } from "../services/outbox";
import { referralLink } from "../services/referrals";
import { effectiveReferrals, botLink } from "../services/users";
import { audit } from "../services/audit";
import { randomUUID } from "node:crypto";
import type { BotContext, Rows } from "../lib/types";

const PAGE = 6;

export async function resolveFile(ref: string, includeDeleted = false): Promise<File | null> {
  const r = ref.trim();
  if (!r) return null;
  const base = includeDeleted ? {} : { deletedAt: null };
  const exact = await prisma.file.findFirst({ where: { id: r, ...base } });
  if (exact) return exact;
  if (r.length >= 6) {
    const matches = await prisma.file.findMany({ where: { id: { endsWith: r }, ...base }, take: 2 });
    if (matches.length === 1) return matches[0]!;
  }
  return null;
}

const pending = new Map<string, { args: string; expires: number }>();
setInterval(() => { for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k); }, 60_000).unref();

// ───────────────────────── browsing ─────────────────────────
export async function showFileList(ctx: BotContext, page: number, catIdx: number) {
  const cats = (await prisma.file.groupBy({ by: ["category"], where: visibleFile, _count: { _all: true }, orderBy: { category: "asc" } }));
  const cat = catIdx >= 0 ? cats[catIdx]?.category : undefined;
  const where = { ...visibleFile, ...(cat ? { category: cat } : {}) };
  const total = await prisma.file.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const p = clamp(page, 0, pages - 1);
  const files = await prisma.file.findMany({ where, orderBy: { createdAt: "desc" }, skip: p * PAGE, take: PAGE });

  const rows: Rows = files.map((f) => [btn.cb(truncate(fileLine(f), 56), `f:i:${f.id}`)]);
  const nav: Rows[number] = [];
  if (p > 0) nav.push(btn.cb("◀️", `f:l:${p - 1}:${catIdx}`));
  nav.push(btn.cb(`${p + 1}/${pages}`, "noop"));
  if (p < pages - 1) nav.push(btn.cb("▶️", `f:l:${p + 1}:${catIdx}`));
  rows.push(nav);
  const catRow: Rows[number] = [btn.cb(catIdx < 0 ? "• All" : "All", "f:l:0:-1")];
  cats.slice(0, 4).forEach((c, i) => catRow.push(btn.cb(`${i === catIdx ? "• " : ""}${truncate(c.category, 12)}`, `f:l:0:${i}`)));
  if (cats.length) rows.push(catRow);
  rows.push([btn.cb("⬅️ Menu", "menu:home")]);

  const head = `📂 <b>FILE LIBRARY</b>${cat ? ` · ${escapeMarkup(cat)}` : ""}\n${total} release${total === 1 ? "" : "s"} · 🔒 = referrals needed, 🆓 = free\nYou have <b>${effectiveReferrals(ctx.dbUser!)}</b> valid referrals.\n`;
  return screen(ctx, total ? head : `${head}\n<i>Nothing published yet.</i>`, rows);
}

export async function openFile(ctx: BotContext, ref: string) {
  const f = await resolveFile(ref);
  if (!f || !f.isPublished || !f.isAvailable) return say(ctx, "❌ That file doesn't exist or is currently unavailable.");
  const rows: Rows = [[btn.cb("📥 Get file", `f:g:${f.id}`)], [btn.cb("⬅️ Library", "f:l:0:-1")]];
  if (f.thumbFileId && !ctx.callbackQuery) {
    const c = await compose(fileCard(f), {}, rows);
    return sendComposed(ctx.api, ctx.chat!.id, c, { media: { type: "photo", fileId: f.thumbFileId } }).catch(() => say(ctx, fileCard(f), rows));
  }
  return ctx.callbackQuery ? screen(ctx, fileCard(f), rows) : say(ctx, fileCard(f), rows);
}

async function getFile(ctx: BotContext, id: string) {
  if (!(await enforceGates(ctx))) return;
  const f = await resolveFile(id);
  if (!f || !f.isPublished || !f.isAvailable) return ctx.reply("❌ That file is unavailable.");
  const user = ctx.dbUser!;
  const access = await checkAccess(user, f, isStaff(ctx));
  if (!access.ok) {
    const link = await referralLink(ctx.api, user.referralCode);
    const left = access.need - access.have;
    return screen(ctx, [
      `🔒 <b>${escapeMarkup(f.title)}</b> is sealed.`, "",
      `${progressBar(access.have, access.need)}  <b>${access.have}/${access.need}</b> valid referrals`,
      `Invite <b>${left}</b> more real ${left === 1 ? "person" : "people"} to unlock it.`, "",
      `Your link:\n${escapeMarkup(link)}`,
    ].join("\n"), [
      [btn.url("📤 Share my link", `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("Join THE HELLBORN EMPIRE")}`)],
      [btn.cb("⬅️ Library", "f:l:0:-1")],
    ]);
  }
  try {
    await deliverFile(ctx.api, ctx.chat!.id, f, user, access.method);
  } catch (err) {
    await audit({ action: "FILE_DELIVERY_FAILED", entityType: "File", entityId: f.id, metadata: { message: String(err) } });
    return ctx.reply("⚠️ I couldn't deliver that file right now. The admins have been notified.");
  }
}

// ───────────────────────── announcing ─────────────────────────
export async function announceFile(ctx: { api: BotContext["api"] }, f: File) {
  const groups = await announceTargets("files");
  const link = await botLink(ctx.api, `f_${f.id}`);
  for (const g of groups) {
    await enqueue({
      chatId: g.chatId, kind: "FILE_ANNOUNCE",
      markup: `🕷 <b>NEW FILE DROP</b>\n\n📂 <b>${escapeMarkup(f.title)}</b>\n${f.description ? `${escapeMarkup(truncate(f.description, 200))}\n` : ""}🏷 ${escapeMarkup(f.category)} · ${f.requiredReferrals > 0 ? `🔒 ${f.requiredReferrals} referrals` : "🆓 free"}`,
      rows: [[btn.url("🔓 Open in bot", link)]],
      media: f.thumbFileId ? { type: "photo", fileId: f.thumbFileId } : undefined,
    });
    await prisma.telegramGroup.update({ where: { id: g.id }, data: { lastAnnouncementAt: new Date() } });
    await audit({ action: "FILE_ANNOUNCED", entityType: "File", entityId: f.id, metadata: { groupId: g.id, chatId: g.chatId } });
  }
  return groups.length;
}

// ───────────────────────── admin: add ─────────────────────────
async function createFromArgs(ctx: BotContext, args: string, mediaMsg: Message | undefined) {
  const quiet = /\s--quiet\b/.test(` ${args}`);
  const clean = args.replace(/\s*--quiet\b/g, "").trim();
  const [title = "", category = "General", refsRaw = "0", description = "", url = ""] = clean.split("|").map((s) => s.trim());
  if (!title || title.length > 100) return say(ctx, "Title is required (max 100 chars).");
  const refs = Number.parseInt(refsRaw || "0", 10);
  if (!Number.isInteger(refs) || refs < 0 || refs > 10_000) return say(ctx, "Referrals required must be a number from 0 to 10000.");
  if (category.length > 30 || description.length > 500) return say(ctx, "Category ≤ 30 chars, description ≤ 500 chars.");

  const media = extractMedia(mediaMsg);
  let data;
  if (media && mediaMsg) {
    const backup = await backupToStorage(ctx.api, mediaMsg);
    data = {
      kind: media.kind, telegramFileId: media.fileId, telegramUniqueId: media.uniqueId, fileName: media.fileName, mimeType: media.mimeType,
      fileSize: media.size ? BigInt(media.size) : null, thumbFileId: media.thumbFileId, storageChatId: backup?.chatId, storageMessageId: backup?.messageId,
    };
  } else if (/^https?:\/\/\S+$/i.test(url)) {
    data = { kind: "LINK" as const, externalUrl: url };
  } else {
    pending.set(String(ctx.from!.id), { args, expires: Date.now() + 10 * 60_000 });
    return say(ctx, `📤 Ready. Now send the file (document, archive, photo, video, audio…) within 10 minutes.\n<b>${escapeMarkup(title)}</b> · ${escapeMarkup(category)} · ${refs} referrals`);
  }
  const f = await prisma.file.create({
    data: { title, category: category || "General", description: description || null, requiredReferrals: refs, uploadedById: ctx.dbUser!.id, ...data },
  });
  await audit({ actor: String(ctx.from!.id), action: "FILE_CREATED", entityType: "File", entityId: f.id, metadata: { title } });
  const announced = quiet ? 0 : await announceFile(ctx, f);
  const warn = !f.storageMessageId && f.kind !== "LINK" ? "\n⚠️ No backup copy (set STORAGE_CHANNEL_ID for durable storage)." : "";
  return say(ctx, `✅ <b>Published</b>\n📂 ${escapeMarkup(f.title)}\n🆔 <code>${shortId(f.id)}</code>  ·  ${f.kind.toLowerCase()}${f.fileSize ? ` · ${formatBytes(f.fileSize)}` : ""}\n🔒 ${f.requiredReferrals} referrals\n📢 Announced to ${announced} group${announced === 1 ? "" : "s"}${warn}`, [[btn.cb("📄 Open", `f:i:${f.id}`)]]);
}

export function register(bot: Bot<BotContext>) {
  cmd(bot, "files", { privateOnly: true }, async (ctx) => { if (await enforceGates(ctx)) return showFileList(ctx, 0, -1); });

  cmd(bot, "search", { privateOnly: true }, async (ctx, q) => {
    if (q.length < 2) return say(ctx, "Usage: /search &lt;text&gt;");
    if (!(await enforceGates(ctx))) return;
    const files = await prisma.file.findMany({
      where: { ...visibleFile, OR: [{ title: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }, { category: { contains: q, mode: "insensitive" } }] },
      orderBy: { createdAt: "desc" }, take: 10,
    });
    if (!files.length) return say(ctx, `🔎 No files match “${escapeMarkup(q)}”. Can't find it? Use /request.`);
    return say(ctx, `🔎 <b>${files.length}</b> result${files.length === 1 ? "" : "s"} for “${escapeMarkup(q)}”`, files.map((f) => [btn.cb(truncate(fileLine(f), 56), `f:i:${f.id}`)]));
  });

  cmd(bot, "fileinfo", { privateOnly: true }, async (ctx, ref) => {
    const f = await resolveFile(ref, isStaff(ctx));
    if (!f || (!isStaff(ctx) && (!f.isPublished || !f.isAvailable))) return say(ctx, "Usage: /fileinfo &lt;id&gt; — file not found.");
    let extra = "";
    if (isStaff(ctx)) {
      extra = `\n\n<b>Staff</b>\n🆔 <code>${f.id}</code> (short <code>${shortId(f.id)}</code>)\n📤 Deliveries: ${f.deliveryCount}\n💾 Backup: ${f.storageMessageId ? "yes" : "no"}\n👁 Published: ${f.isPublished} · Available: ${f.isAvailable}${f.deletedAt ? " · DELETED" : ""}\n🧩 Telegram unique id: <code>${f.telegramUniqueId ?? "—"}</code>`;
    }
    return say(ctx, fileCard(f) + extra, [[btn.cb("📥 Get file", `f:g:${f.id}`)]]);
  });

  cmd(bot, "addfile", { perm: "FILES", privateOnly: true, caption: true,
    usage: "/addfile Title | Category | Referrals | Description" }, async (ctx, args, media) => {
    if (!args) return say(ctx, "📤 <b>Add file</b>\nSend a file with the caption, or reply to a file, using:\n<code>/addfile Title | Category | Referrals | Description</code>\nAdd <code>--quiet</code> to skip group announcements.\nFor a link instead of a file add a 5th field: <code>Title | Cat | 0 | Desc | https://…</code>");
    return createFromArgs(ctx, args, media);
  });

  // completes a pending /addfile when the admin sends the media afterwards
  bot.on("message", async (ctx, next) => {
    const key = String(ctx.from?.id ?? "");
    const p = pending.get(key);
    if (!p || p.expires < Date.now() || ctx.chat.type !== "private") return next();
    if (ctx.message.caption?.startsWith("/") || ctx.message.text) return next();
    const media = extractMedia(ctx.message);
    if (!media) return next();
    pending.delete(key);
    return createFromArgs(ctx, p.args, ctx.message);
  });

  cmd(bot, "editfile", { perm: "FILES", privateOnly: true, caption: true }, async (ctx, args, media) => {
    const [ref = "", field = "", ...rest] = args.split(/\s+/);
    const value = rest.join(" ").trim();
    const usage = "✏️ <b>Edit file</b>\n/editfile &lt;id&gt; title|desc|category|refs|available|published|url &lt;value&gt;\n/editfile &lt;id&gt; thumb — reply to a photo\n/editfile &lt;id&gt; replace — reply to the new file";
    const f = await resolveFile(ref);
    if (!f || !field) return say(ctx, usage);
    const data: Record<string, unknown> = {};
    switch (field.toLowerCase()) {
      case "title": if (!value || value.length > 100) return say(ctx, "Title 1–100 chars."); data["title"] = value; break;
      case "desc": case "description": if (value.length > 500) return say(ctx, "Max 500 chars."); data["description"] = value || null; break;
      case "category": if (!value || value.length > 30) return say(ctx, "Category 1–30 chars."); data["category"] = value; break;
      case "refs": { const n = Number.parseInt(value, 10); if (!Number.isInteger(n) || n < 0 || n > 10_000) return say(ctx, "Refs must be 0–10000."); data["requiredReferrals"] = n; break; }
      case "available": case "published": {
        if (!/^(on|off|true|false)$/i.test(value)) return say(ctx, "Use on or off.");
        data[field.toLowerCase() === "available" ? "isAvailable" : "isPublished"] = /^(on|true)$/i.test(value); break;
      }
      case "url": if (f.kind !== "LINK" || !/^https?:\/\/\S+$/i.test(value)) return say(ctx, "Only link files take a url (https://…)."); data["externalUrl"] = value; break;
      case "thumb": { const m = extractMedia(media); if (m?.kind !== "PHOTO") return say(ctx, "Reply to a photo."); data["thumbFileId"] = m.fileId; break; }
      case "replace": {
        const m = extractMedia(media);
        if (!m || !media) return say(ctx, "Reply to the new file with /editfile &lt;id&gt; replace.");
        const backup = await backupToStorage(ctx.api, media);
        Object.assign(data, { kind: m.kind, telegramFileId: m.fileId, telegramUniqueId: m.uniqueId, fileName: m.fileName, mimeType: m.mimeType, fileSize: m.size ? BigInt(m.size) : null, thumbFileId: m.thumbFileId ?? f.thumbFileId, storageChatId: backup?.chatId ?? null, storageMessageId: backup?.messageId ?? null });
        break;
      }
      default: return say(ctx, usage);
    }
    await prisma.file.update({ where: { id: f.id }, data });
    await audit({ actor: String(ctx.from!.id), action: "FILE_EDITED", entityType: "File", entityId: f.id, metadata: { field } });
    return say(ctx, `✅ Updated <b>${escapeMarkup(field)}</b> of “${escapeMarkup(f.title)}”.`);
  });

  cmd(bot, "setref", { perm: "REFERRALS", privateOnly: true }, async (ctx, args) => {
    const [ref = "", n = ""] = args.split(/\s+/);
    const f = await resolveFile(ref);
    const count = Number.parseInt(n, 10);
    if (!f || !Number.isInteger(count) || count < 0 || count > 10_000) return say(ctx, "Usage: /setref &lt;file id&gt; &lt;count&gt;");
    await prisma.file.update({ where: { id: f.id }, data: { requiredReferrals: count } });
    await audit({ actor: String(ctx.from!.id), action: "FILE_REFS_SET", entityType: "File", entityId: f.id, metadata: { count } });
    return say(ctx, `✅ “${escapeMarkup(f.title)}” now needs <b>${count}</b> referrals.`);
  });

  cmd(bot, "deletefile", { perm: "FILES", privateOnly: true }, async (ctx, ref) => {
    const f = await resolveFile(ref);
    if (!f) return say(ctx, "Usage: /deletefile &lt;id&gt;");
    return say(ctx, `🗑 Delete <b>${escapeMarkup(f.title)}</b>?\nIt disappears for everyone. Existing unlock records are kept.`, [[btn.cb("✅ Delete", `f:d:y:${f.id}`), btn.cb("❌ Cancel", "f:d:n:x")]]);
  });

  cmd(bot, "filebroadcast", { perm: "BROADCAST", privateOnly: true }, async (ctx, args) => {
    const [ref = "", scope = ""] = args.split(/\s+/);
    const f = await resolveFile(ref);
    if (!f || !f.isPublished) return say(ctx, "Usage: /filebroadcast &lt;id&gt; [users]\nDefault: announce to enabled groups. Add <code>users</code> to also message every opted-in user.");
    const groups = await announceFile(ctx, f);
    let users = 0;
    if (scope.toLowerCase() === "users") {
      const batchId = `file:${f.id}:${randomUUID().slice(0, 8)}`;
      const recipients = await prisma.user.findMany({
        where: { status: "ACTIVE", botBlocked: false, OR: [{ profile: null }, { profile: { notifyFiles: true } }] }, select: { id: true, telegramId: true },
      });
      const link = await botLink(ctx.api, `f_${f.id}`);
      const c = await compose(`🕷 <b>NEW RELEASE</b>\n📂 <b>${escapeMarkup(f.title)}</b>\n${f.requiredReferrals ? `🔒 ${f.requiredReferrals} referrals` : "🆓 Free"}`, {}, [[btn.url("🔓 Open", link)]]);
      users = await enqueueBroadcast(recipients.map((r) => ({ chatId: r.telegramId, userId: r.id })), "FILE_BROADCAST", c, f.thumbFileId ? { type: "photo", fileId: f.thumbFileId } : undefined, batchId);
    }
    await audit({ actor: String(ctx.from!.id), action: "FILE_BROADCAST", entityType: "File", entityId: f.id, metadata: { groups, users } });
    return say(ctx, `📢 Queued: <b>${groups}</b> group${groups === 1 ? "" : "s"}${users ? ` and <b>${users}</b> users` : ""}. Delivery is rate-limited and retried automatically.`);
  });

  cb(bot, /^f:l:(\d+):(-?\d+)$/, undefined, async (ctx, m) => { await ctx.answerCallbackQuery(); if (await enforceGates(ctx)) return showFileList(ctx, Number(m[1]), Number(m[2])); });
  cb(bot, /^f:i:(\w+)$/, undefined, async (ctx, m) => { await ctx.answerCallbackQuery(); return openFile(ctx, m[1]!); });
  cb(bot, /^f:g:(\w+)$/, undefined, async (ctx, m) => { await ctx.answerCallbackQuery(); return getFile(ctx, m[1]!); });
  cb(bot, /^f:d:n:\w+$/, "FILES", async (ctx) => { await ctx.answerCallbackQuery(); return screen(ctx, "Cancelled."); });
  cb(bot, /^f:d:y:(\w+)$/, "FILES", async (ctx, m) => {
    const active = await prisma.giveaway.count({ where: { fileId: m[1]!, status: "ACTIVE" } });
    if (active) return ctx.answerCallbackQuery({ text: "An active giveaway uses this file. Cancel it first.", show_alert: true });
    const f = await prisma.file.update({ where: { id: m[1]! }, data: { deletedAt: new Date(), isPublished: false } });
    await audit({ actor: String(ctx.from!.id), action: "FILE_DELETED", entityType: "File", entityId: f.id, metadata: { title: f.title } });
    await ctx.answerCallbackQuery({ text: "Deleted." });
    return screen(ctx, `🗑 <b>${escapeMarkup(f.title)}</b> deleted.`);
  });
  bot.callbackQuery("noop", (ctx) => ctx.answerCallbackQuery());
}
