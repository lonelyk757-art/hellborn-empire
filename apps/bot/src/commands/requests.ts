import type { Bot } from "grammy";
import { prisma, type FileRequest, type User } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { cmd, cb } from "../lib/commands";
import { can } from "../lib/auth";
import { btn, say, screen } from "../lib/ui";
import { clamp, displayName, fmtDate, truncate } from "../lib/util";
import { enforceGates } from "../services/gates";
import { addReply, closeRequest, createRequest, findByNumber, MAX_OPEN_PER_USER } from "../services/requests";
import { extractMedia } from "../services/files";
import type { BotContext, Rows } from "../lib/types";

const PAGE = 6;
const replyPending = new Map<string, { requestId: string; expires: number }>();
setInterval(() => { for (const [k, v] of replyPending) if (v.expires < Date.now()) replyPending.delete(k); }, 60_000).unref();

const parseNum = (s: string) => { const n = Number(s.replace("#", "")); return Number.isInteger(n) && n > 0 ? n : null; };
const icon = (s: string) => ({ OPEN: "🟢", FULFILLED: "✅", CANCELLED: "🚫", REMOVED: "🗑" }[s] ?? "•");

export async function showRequests(ctx: BotContext, page: number) {
  const where = { status: "OPEN" as const };
  const total = await prisma.fileRequest.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const p = clamp(page, 0, pages - 1);
  const rows = await prisma.fileRequest.findMany({ where, orderBy: { createdAt: "desc" }, skip: p * PAGE, take: PAGE, include: { _count: { select: { replies: true } }, user: { include: { profile: true } } } });
  const kb: Rows = rows.map((r) => [btn.cb(`#${r.number} · ${truncate(r.text, 34)} (${r._count.replies}💬)`, `rq:v:${r.id}`)]);
  const nav: Rows[number] = [];
  if (p > 0) nav.push(btn.cb("◀️", `rq:p:${p - 1}`));
  nav.push(btn.cb(`${p + 1}/${pages}`, "noop"));
  if (p < pages - 1) nav.push(btn.cb("▶️", `rq:p:${p + 1}`));
  kb.push(nav, [btn.cb("📨 My requests", "rq:mine"), btn.cb("⬅️ Menu", "menu:home")]);
  return screen(ctx, `📨 <b>REQUEST BOARD</b>\n${total} open · create one with <code>/request what you need</code>${total ? "" : "\n\n<i>No open requests.</i>"}`, kb);
}

async function showMine(ctx: BotContext) {
  const rows = await prisma.fileRequest.findMany({ where: { userId: ctx.dbUser!.id }, orderBy: { createdAt: "desc" }, take: 10, include: { _count: { select: { replies: true } } } });
  const kb: Rows = rows.map((r) => [btn.cb(`${icon(r.status)} #${r.number} · ${truncate(r.text, 30)} (${r._count.replies}💬)`, `rq:v:${r.id}`)]);
  kb.push([btn.cb("📨 Board", "rq:p:0"), btn.cb("⬅️ Menu", "menu:home")]);
  return screen(ctx, rows.length ? "📨 <b>MY REQUESTS</b>" : `📨 <b>MY REQUESTS</b>\n\n<i>You haven't made any. Try /request &lt;what you need&gt;  (max ${MAX_OPEN_PER_USER} open at once).</i>`, kb);
}

async function showRequest(ctx: BotContext, id: string) {
  const r = await prisma.fileRequest.findUnique({ where: { id }, include: { user: { include: { profile: true } }, replies: { orderBy: { createdAt: "asc" }, take: 15, include: { user: { include: { profile: true } } } } } });
  if (!r) return screen(ctx, "Request not found.");
  const owner = r.userId === ctx.dbUser!.id;
  const lines = [
    `📨 <b>Request #${r.number}</b> ${icon(r.status)} ${r.status}`, `by ${escapeMarkup(displayName(r.user))} · ${fmtDate(r.createdAt)}`, "", escapeMarkup(r.text), "",
    `<b>Replies (${r.replies.length})</b>`,
    ...(r.replies.length ? r.replies.map((x) => `${r.fulfilledReplyId === x.id ? "🏅" : "💬"} ${escapeMarkup(displayName(x.user))}: ${x.text ? escapeMarkup(truncate(x.text, 160)) : "<i>[attachment]</i>"}`) : ["<i>None yet.</i>"]),
  ];
  const kb: Rows = [];
  if (r.status === "OPEN") {
    if (!owner) kb.push([btn.cb("💬 I have it — reply", `rq:r:${r.id}`)]);
    if (owner) kb.push([btn.cb("🚫 Cancel request", `rq:c:${r.id}`)]);
    if (can(ctx, "REQUESTS")) kb.push([btn.cb("🗑 Remove (moderate)", `rq:x:${r.id}`)]);
  }
  kb.push([btn.cb("⬅️ Board", "rq:p:0")]);
  return screen(ctx, lines.join("\n"), kb);
}

async function submitReply(ctx: BotContext, req: FileRequest & { user: User }, text: string | undefined, media?: { type: string; fileId: string }) {
  if (req.status !== "OPEN") return say(ctx, "That request is already closed.");
  if (req.userId === ctx.dbUser!.id) return say(ctx, "You can't reply to your own request.");
  const res = await addReply(ctx.api, req, ctx.dbUser!, { text, mediaType: media?.type, mediaFileId: media?.fileId });
  return say(ctx, "error" in res ? `⚠️ ${res.error}` : `✅ Reply sent to the requester of <code>#${req.number}</code>.`);
}

export function register(bot: Bot<BotContext>) {
  cmd(bot, "request", { privateOnly: true }, async (ctx, text) => {
    if (text.length < 5 || text.length > 500) return say(ctx, "Usage: /request &lt;what you're looking for&gt;\nExample: <code>/request Who has NIGHTMARE MD?</code>\n(5–500 characters)");
    if (!(await enforceGates(ctx))) return;
    const res = await createRequest(ctx.api, ctx.dbUser!, text);
    if ("error" in res) return say(ctx, `⚠️ ${res.error}`);
    return say(ctx, `📨 Request <b>#${res.request.number}</b> published.\nBroadcast queued to <b>${res.notified}</b> eligible member${res.notified === 1 ? "" : "s"}. You'll be notified of replies.\nClose it with <code>/closeRequest ${res.request.number}</code>.`);
  });

  cmd(bot, "requests", { privateOnly: true }, async (ctx) => { if (await enforceGates(ctx)) return showRequests(ctx, 0); });
  cmd(bot, "myrequests", { privateOnly: true }, (ctx) => showMine(ctx));

  cmd(bot, "reply", { privateOnly: true, caption: true }, async (ctx, args, media) => {
    const m = /^#?(\d+)\s*([\s\S]*)$/.exec(args);
    if (!m) return say(ctx, "Usage: /reply &lt;request #&gt; &lt;message&gt;\nYou can also attach a file with the command as its caption.");
    const req = await findByNumber(Number(m[1]));
    if (!req) return say(ctx, "Request not found.");
    const ex = extractMedia(media);
    const text = (m[2] ?? "").trim();
    if (!text && !ex) return say(ctx, "Write a message or attach a file.");
    return submitReply(ctx, req, text || undefined, ex ? { type: ex.kind.toLowerCase(), fileId: ex.fileId } : undefined);
  });

  // "💬 I have it" → next message from this user becomes the reply (text or file)
  bot.on("message", async (ctx, next) => {
    const p = replyPending.get(String(ctx.from?.id));
    if (!p || p.expires < Date.now() || ctx.chat.type !== "private" || ctx.message.text?.startsWith("/")) return next();
    replyPending.delete(String(ctx.from.id));
    const req = await prisma.fileRequest.findUnique({ where: { id: p.requestId }, include: { user: true } });
    if (!req) return ctx.reply("Request not found.");
    const ex = extractMedia(ctx.message);
    const text = (ctx.message.text ?? ctx.message.caption ?? "").trim();
    if (!text && !ex) return next();
    return submitReply(ctx, req, text || undefined, ex ? { type: ex.kind.toLowerCase(), fileId: ex.fileId } : undefined);
  });

  const closer = (status: "FULFILLED" | "CANCELLED") => async (ctx: BotContext, args: string) => {
    const n = parseNum(args.split(/\s+/)[0] ?? "");
    if (!n) return say(ctx, `Usage: /${status === "FULFILLED" ? "closeRequest" : "cancelrequest"} &lt;request #&gt;`);
    const req = await findByNumber(n);
    if (!req || (req.userId !== ctx.dbUser!.id && !can(ctx, "REQUESTS"))) return say(ctx, "Request not found (or it isn't yours).");
    const ok = await closeRequest(ctx.api, req, status, { by: String(ctx.from!.id) });
    return say(ctx, ok ? `${status === "FULFILLED" ? "✅ Marked as fulfilled" : "🚫 Cancelled"}: <code>#${req.number}</code>` : "That request is already closed.");
  };
  cmd(bot, ["closeRequest", "closerequest"], { privateOnly: true }, closer("FULFILLED"));
  cmd(bot, "cancelrequest", { privateOnly: true }, closer("CANCELLED"));

  cmd(bot, "removerequest", { perm: "REQUESTS", privateOnly: true }, async (ctx, args) => {
    const n = parseNum(args.split(/\s+/)[0] ?? "");
    const req = n ? await findByNumber(n) : null;
    if (!req) return say(ctx, "Usage: /removerequest &lt;request #&gt;");
    const ok = await closeRequest(ctx.api, req, "REMOVED", { by: String(ctx.from!.id) });
    return say(ctx, ok ? `🗑 Request <code>#${req.number}</code> removed.` : "Already closed.");
  });

  cb(bot, /^rq:p:(\d+)$/, undefined, async (ctx, m) => { await ctx.answerCallbackQuery(); if (await enforceGates(ctx)) return showRequests(ctx, Number(m[1])); });
  cb(bot, /^rq:mine$/, undefined, async (ctx) => { await ctx.answerCallbackQuery(); return showMine(ctx); });
  cb(bot, /^rq:v:(\w+)$/, undefined, async (ctx, m) => { await ctx.answerCallbackQuery(); return showRequest(ctx, m[1]!); });
  cb(bot, /^rq:r:(\w+)$/, undefined, async (ctx, m) => {
    const req = await prisma.fileRequest.findUnique({ where: { id: m[1]! } });
    if (!req || req.status !== "OPEN") return ctx.answerCallbackQuery({ text: "This request is closed.", show_alert: true });
    if (req.userId === ctx.dbUser!.id) return ctx.answerCallbackQuery({ text: "That's your own request.", show_alert: true });
    replyPending.set(String(ctx.from!.id), { requestId: req.id, expires: Date.now() + 10 * 60_000 });
    await ctx.answerCallbackQuery();
    return ctx.reply(`💬 Send your answer to request <b>#${req.number}</b> now — text, a link, or a file. (10 minutes)`, { parse_mode: "HTML" });
  });
  cb(bot, /^rq:ok:(\w+)$/, undefined, async (ctx, m) => {
    const reply = await prisma.requestReply.findUnique({ where: { id: m[1]! }, include: { request: { include: { user: true } } } });
    if (!reply || reply.request.userId !== ctx.dbUser!.id) return ctx.answerCallbackQuery({ text: "Only the requester can do that.", show_alert: true });
    const ok = await closeRequest(ctx.api, reply.request, "FULFILLED", { replyId: reply.id, by: String(ctx.from!.id) });
    await ctx.answerCallbackQuery({ text: ok ? "Marked as fulfilled ✅" : "Already closed." });
    return screen(ctx, ok ? `✅ Request <code>#${reply.request.number}</code> fulfilled. Thanks for using the board!` : "Already closed.");
  });
  cb(bot, /^rq:c:(\w+)$/, undefined, async (ctx, m) => {
    const req = await prisma.fileRequest.findUnique({ where: { id: m[1]! }, include: { user: true } });
    if (!req || req.userId !== ctx.dbUser!.id) return ctx.answerCallbackQuery({ text: "Not yours.", show_alert: true });
    await closeRequest(ctx.api, req, "CANCELLED", { by: String(ctx.from!.id) });
    await ctx.answerCallbackQuery({ text: "Cancelled." });
    return showRequests(ctx, 0);
  });
  cb(bot, /^rq:x:(\w+)$/, "REQUESTS", async (ctx, m) => {
    const req = await prisma.fileRequest.findUnique({ where: { id: m[1]! }, include: { user: true } });
    if (!req) return ctx.answerCallbackQuery({ text: "Not found." });
    await closeRequest(ctx.api, req, "REMOVED", { by: String(ctx.from!.id) });
    await ctx.answerCallbackQuery({ text: "Removed." });
    return showRequests(ctx, 0);
  });
}
