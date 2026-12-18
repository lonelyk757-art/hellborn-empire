import type { Api } from "grammy";
import { prisma, type FileRequest, type User } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { getSetting } from "./settings";
import { nextSeq } from "./sequence";
import { enqueueBroadcast, enqueue } from "./outbox";
import { audit } from "./audit";
import { btn, compose } from "../lib/ui";
import { displayName } from "../lib/util";
import type { UserWithProfile } from "./users";

export const MAX_OPEN_PER_USER = 5;
export const MAX_PER_HOUR = 3;

export async function createRequest(api: Api, user: UserWithProfile, text: string) {
  const open = await prisma.fileRequest.count({ where: { userId: user.id, status: "OPEN" } });
  if (open >= MAX_OPEN_PER_USER) return { error: `You already have ${open} open requests. Close one with /closeRequest first.` } as const;
  const recent = await prisma.fileRequest.count({ where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 3_600_000) } } });
  if (recent >= MAX_PER_HOUR) return { error: "Slow down — you can create 3 requests per hour." } as const;

  const number = await nextSeq("request");
  const req = await prisma.fileRequest.create({ data: { number, userId: user.id, text } });
  await audit({ userId: user.id, action: "REQUEST_CREATED", entityType: "FileRequest", entityId: req.id, metadata: { number }, visible: true });

  // Eligible = active, reachable, opted in, not the requester; most recently active first, capped.
  const limit = await getSetting<number>("requests.broadcast_limit");
  const eligible = await prisma.user.findMany({
    where: { status: "ACTIVE", botBlocked: false, id: { not: user.id }, OR: [{ profile: null }, { profile: { notifyRequests: true } }] },
    orderBy: { lastSeenAt: "desc" }, take: limit, select: { id: true, telegramId: true },
  });
  const composed = await compose(
    `📨 <b>File request</b> <code>#${number}</code>\nfrom ${escapeMarkup(displayName(user))}\n\n${escapeMarkup(text)}\n\n<i>Have it? Tap reply and send the file or a link.</i>`,
    {}, [[btn.cb("💬 I have it — reply", `rq:r:${req.id}`)]],
  );
  await enqueueBroadcast(eligible.map((e) => ({ chatId: e.telegramId, userId: e.id })), "REQUEST_BROADCAST", composed, undefined, `request:${req.id}`);
  return { request: req, notified: eligible.length } as const;
}

export async function findByNumber(n: number) {
  return prisma.fileRequest.findUnique({ where: { number: n }, include: { user: true } });
}

export async function addReply(api: Api, req: FileRequest & { user: User }, replier: UserWithProfile, input: { text?: string; mediaType?: string; mediaFileId?: string }) {
  const count = await prisma.requestReply.count({ where: { requestId: req.id, userId: replier.id } });
  if (count >= 10) return { error: "You've reached the reply limit for this request." } as const;
  const reply = await prisma.requestReply.create({ data: { requestId: req.id, userId: replier.id, text: input.text, mediaType: input.mediaType, mediaFileId: input.mediaFileId } });
  await audit({ userId: replier.id, action: "REQUEST_REPLIED", entityType: "FileRequest", entityId: req.id, visible: true });
  await enqueue({
    userId: req.userId, chatId: req.user.telegramId, kind: "REQUEST_REPLY",
    markup: `💬 <b>New reply</b> to your request <code>#${req.number}</code>\nfrom ${escapeMarkup(displayName(replier))}${input.text ? `\n\n${escapeMarkup(input.text)}` : ""}`,
    rows: [[btn.cb("✅ This fulfilled it", `rq:ok:${reply.id}`)], [btn.cb("💬 All replies", `rq:v:${req.id}`)]],
    media: input.mediaFileId ? { type: input.mediaType ?? "document", fileId: input.mediaFileId } : undefined,
  });
  return { reply } as const;
}

export async function closeRequest(api: Api, req: FileRequest & { user: User }, status: "FULFILLED" | "CANCELLED" | "REMOVED", opts: { replyId?: string; by: string }) {
  const r = await prisma.fileRequest.updateMany({
    where: { id: req.id, status: "OPEN" },
    data: { status, closedAt: new Date(), fulfilledReplyId: opts.replyId ?? null },
  });
  if (r.count !== 1) return false;
  await audit({ actor: opts.by, userId: req.userId, action: `REQUEST_${status}`, entityType: "FileRequest", entityId: req.id, visible: true });
  if (status === "FULFILLED" && opts.replyId) {
    const reply = await prisma.requestReply.findUnique({ where: { id: opts.replyId }, include: { user: true } });
    if (reply) await enqueue({ userId: reply.userId, chatId: reply.user.telegramId, kind: "REQUEST_ACCEPTED", markup: `🏅 Your reply to request <code>#${req.number}</code> was marked as the answer. Thank you!` });
  }
  if (status === "REMOVED") await enqueue({ userId: req.userId, chatId: req.user.telegramId, kind: "REQUEST_REMOVED", markup: `🗑 Your request <code>#${req.number}</code> was removed by a moderator.` });
  return true;
}
