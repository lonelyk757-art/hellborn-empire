import type { Api } from "grammy";
import type { Chat, ChatMember } from "grammy/types";
import { prisma, type GroupType } from "@hellborn/database";
import { log } from "../config";

export const toGroupType = (c: Chat): GroupType => (c.type === "channel" ? "CHANNEL" : c.type === "supergroup" ? "SUPERGROUP" : "GROUP");

/** Can the bot post in this chat given its own membership status? */
export function botCanPostFrom(chatType: Chat["type"], m: ChatMember): boolean {
  switch (m.status) {
    case "creator": return true;
    case "administrator": return chatType === "channel" ? Boolean(m.can_post_messages) : true;
    case "member": return chatType !== "channel"; // plain members can't post in channels
    case "restricted": return chatType !== "channel" && Boolean((m as { can_send_messages?: boolean }).can_send_messages);
    default: return false;
  }
}

export async function upsertGroup(chat: Chat, canPost: boolean, opts: { enable?: boolean } = {}) {
  if (chat.type === "private") return null;
  const data = { title: "title" in chat ? chat.title : undefined, username: "username" in chat ? chat.username ?? null : null, type: toGroupType(chat), botCanPost: canPost };
  return prisma.telegramGroup.upsert({
    where: { chatId: String(chat.id) },
    update: { ...data, ...(opts.enable !== undefined ? { enabled: opts.enable } : {}) },
    create: { chatId: String(chat.id), ...data, enabled: opts.enable ?? false },
  });
}

export async function refreshMemberCount(api: Api, chatId: string) {
  try {
    const memberCount = await api.getChatMemberCount(chatId);
    await prisma.telegramGroup.update({ where: { chatId }, data: { memberCount } });
    return memberCount;
  } catch (err) { log.debug("member count failed", { chatId, err }); return null; }
}

export async function resolveGroup(ref: string | undefined, currentChatId?: number) {
  const r = (ref ?? "").trim();
  if (r) return prisma.telegramGroup.findFirst({ where: /^-?\d+$/.test(r) ? { chatId: r } : { id: r } });
  return currentChatId ? prisma.telegramGroup.findUnique({ where: { chatId: String(currentChatId) } }) : null;
}
