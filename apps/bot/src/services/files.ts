import type { Api } from "grammy";
import type { Message } from "grammy/types";
import { prisma, type File, type FileKind, type User } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { env, log } from "../config";
import { getSetting } from "./settings";
import { effectiveReferrals } from "./users";
import { audit } from "./audit";
import { formatBytes } from "../lib/util";
import { compose, sendComposed } from "../lib/ui";

export interface ExtractedMedia {
  kind: FileKind; fileId: string; uniqueId: string; fileName?: string; mimeType?: string; size?: number; thumbFileId?: string;
}

/** Pulls the uploadable media out of any Telegram message (document, photo, video, audio, GIF, voice, video note). */
export function extractMedia(m: Message | undefined): ExtractedMedia | null {
  if (!m) return null;
  if (m.document) return { kind: "DOCUMENT", fileId: m.document.file_id, uniqueId: m.document.file_unique_id, fileName: m.document.file_name, mimeType: m.document.mime_type, size: m.document.file_size, thumbFileId: m.document.thumbnail?.file_id };
  if (m.photo?.length) { const p = m.photo[m.photo.length - 1]!; return { kind: "PHOTO", fileId: p.file_id, uniqueId: p.file_unique_id, size: p.file_size, thumbFileId: m.photo[0]!.file_id }; }
  if (m.video) return { kind: "VIDEO", fileId: m.video.file_id, uniqueId: m.video.file_unique_id, fileName: m.video.file_name, mimeType: m.video.mime_type, size: m.video.file_size, thumbFileId: m.video.thumbnail?.file_id };
  if (m.audio) return { kind: "AUDIO", fileId: m.audio.file_id, uniqueId: m.audio.file_unique_id, fileName: m.audio.file_name, mimeType: m.audio.mime_type, size: m.audio.file_size, thumbFileId: m.audio.thumbnail?.file_id };
  if (m.animation) return { kind: "ANIMATION", fileId: m.animation.file_id, uniqueId: m.animation.file_unique_id, fileName: m.animation.file_name, mimeType: m.animation.mime_type, size: m.animation.file_size, thumbFileId: m.animation.thumbnail?.file_id };
  if (m.voice) return { kind: "VOICE", fileId: m.voice.file_id, uniqueId: m.voice.file_unique_id, mimeType: m.voice.mime_type, size: m.voice.file_size };
  if (m.video_note) return { kind: "VIDEO_NOTE", fileId: m.video_note.file_id, uniqueId: m.video_note.file_unique_id, size: m.video_note.file_size, thumbFileId: m.video_note.thumbnail?.file_id };
  return null;
}

/** Keeps a private backup copy in STORAGE_CHANNEL_ID so the file survives even if file_ids change. */
export async function backupToStorage(api: Api, from: Message): Promise<{ chatId: string; messageId: number } | null> {
  if (!env.STORAGE_CHANNEL_ID) return null;
  try {
    const copy = await api.copyMessage(env.STORAGE_CHANNEL_ID, from.chat.id, from.message_id);
    return { chatId: env.STORAGE_CHANNEL_ID, messageId: copy.message_id };
  } catch (err) {
    log.error("storage channel backup failed (is the bot an admin there?)", { err });
    return null;
  }
}

export type Access = { ok: true; method: "FREE" | "REFERRALS" | "ADMIN" | "UNLOCKED" } | { ok: false; need: number; have: number };

export async function checkAccess(user: User, file: File, isStaff: boolean): Promise<Access> {
  if (isStaff) return { ok: true, method: "ADMIN" };
  const unlocked = await prisma.fileUnlock.findUnique({ where: { userId_fileId: { userId: user.id, fileId: file.id } } });
  if (unlocked) return { ok: true, method: "UNLOCKED" };
  const have = effectiveReferrals(user);
  if (file.requiredReferrals === 0) return { ok: true, method: "FREE" };
  return have >= file.requiredReferrals ? { ok: true, method: "REFERRALS" } : { ok: false, need: file.requiredReferrals, have };
}

export const visibleFile = { isPublished: true, isAvailable: true, deletedAt: null } as const;

export function captionFor(file: File, footer: string) {
  return `📂 <b>${escapeMarkup(file.title)}</b>${file.description ? `\n${escapeMarkup(file.description)}` : ""}\n\n<i>${escapeMarkup(footer)}</i>`;
}

/** Sends the file and records the unlock/delivery atomically. */
export async function deliverFile(api: Api, chatId: string | number, file: File, user: User, method: "FREE" | "REFERRALS" | "ADMIN" | "GIVEAWAY" | "UNLOCKED") {
  const footer = await getSetting("footer");
  const protect = await getSetting<boolean>("files.protect_content");
  const caption = await compose(captionFor(file, footer));

  if (file.kind === "LINK" && file.externalUrl) {
    await sendComposed(api, chatId, { ...caption, rows: [[{ text: "🔗 Open link", url: file.externalUrl }]] }, { protect });
  } else if (file.storageChatId && file.storageMessageId) {
    await api.copyMessage(chatId, file.storageChatId, file.storageMessageId, {
      caption: caption.text, caption_entities: caption.entities as never, protect_content: protect,
    });
  } else if (file.telegramFileId) {
    const media = { type: file.kind.toLowerCase(), fileId: file.telegramFileId };
    if (file.kind === "VIDEO_NOTE") await api.sendVideoNote(chatId, file.telegramFileId, { protect_content: protect });
    else await sendComposed(api, chatId, caption, { media, protect });
  } else {
    throw new Error(`File ${file.id} has no deliverable source`);
  }

  const recorded = method === "UNLOCKED" ? "FREE" : method;
  const created = await prisma.$transaction(async (tx) => {
    const existing = await tx.fileUnlock.findUnique({ where: { userId_fileId: { userId: user.id, fileId: file.id } } });
    await tx.fileUnlock.upsert({
      where: { userId_fileId: { userId: user.id, fileId: file.id } },
      update: { deliveries: { increment: 1 }, lastDeliveredAt: new Date() },
      create: { userId: user.id, fileId: file.id, method: recorded, deliveries: 1, lastDeliveredAt: new Date() },
    });
    await tx.file.update({ where: { id: file.id }, data: { deliveryCount: { increment: 1 }, ...(existing ? {} : { unlockCount: { increment: 1 } }) } });
    return !existing;
  });
  if (created) await audit({ userId: user.id, action: "FILE_UNLOCKED", entityType: "File", entityId: file.id, metadata: { title: file.title, method }, visible: true });
}

export function fileLine(f: File) {
  const lock = f.requiredReferrals > 0 ? `🔒 ${f.requiredReferrals}` : "🆓";
  return `${lock} · ${f.title}`;
}

export function fileCard(f: File) {
  return [
    `📂 <b>${escapeMarkup(f.title)}</b>`,
    f.description ? escapeMarkup(f.description) : null,
    "",
    `🏷 Category: <b>${escapeMarkup(f.category)}</b>`,
    `📦 Type: ${f.kind.toLowerCase()}${f.fileSize ? ` · ${formatBytes(f.fileSize)}` : ""}`,
    f.requiredReferrals > 0 ? `🔒 Requires <b>${f.requiredReferrals}</b> valid referral${f.requiredReferrals === 1 ? "" : "s"}` : "🆓 Free for everyone",
    `⬇️ Unlocked by ${f.unlockCount} user${f.unlockCount === 1 ? "" : "s"}`,
    !f.isAvailable ? "⛔ Currently unavailable" : null,
  ].filter((l) => l !== null).join("\n");
}

export async function announceTargets(kind: "files" | "giveaways") {
  return prisma.telegramGroup.findMany({
    where: { enabled: true, botCanPost: true, ...(kind === "files" ? { announceFiles: true } : { announceGiveaways: true }) },
  });
}
