import { prisma } from "@hellborn/database";
import type { EmojiRef } from "@hellborn/shared";

const TTL = 20_000;
let map = new Map<string, EmojiRef>();
let loadedAt = 0;

export async function loadEmojiCache(force = false): Promise<Map<string, EmojiRef>> {
  if (!force && Date.now() - loadedAt < TTL) return map;
  const rows = await prisma.emoji.findMany();
  map = new Map(rows.map((e) => [e.name, { id: e.customEmojiId, fallback: e.fallback }]));
  loadedAt = Date.now();
  return map;
}
export const invalidateEmoji = () => { loadedAt = 0; };
