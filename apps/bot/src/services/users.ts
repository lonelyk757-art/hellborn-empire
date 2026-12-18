import type { User as TgUser } from "grammy/types";
import { prisma, type Prisma, type User, type UserProfile } from "@hellborn/database";
import { randomCode, isUniqueError } from "../lib/util";
import { audit } from "./audit";

export type UserWithProfile = User & { profile: UserProfile | null };

/** Finds or creates the account for a Telegram user. `isNew` is true only for the call that created it. */
export async function ensureUser(from: TgUser): Promise<{ user: UserWithProfile; isNew: boolean }> {
  const telegramId = String(from.id);
  const snapshot = {
    telegramUsername: from.username ?? null, firstName: from.first_name ?? null, lastName: from.last_name ?? null,
    languageCode: from.language_code ?? null, isPremium: Boolean(from.is_premium),
  };
  const existing = await prisma.user.findUnique({ where: { telegramId }, include: { profile: true } });
  if (existing) {
    const stale = Date.now() - existing.lastSeenAt.getTime() > 5 * 60_000;
    const changed = existing.telegramUsername !== snapshot.telegramUsername || existing.firstName !== snapshot.firstName
      || existing.lastName !== snapshot.lastName || existing.isPremium !== snapshot.isPremium || existing.botBlocked;
    if (stale || changed) {
      const user = await prisma.user.update({
        where: { id: existing.id }, data: { ...snapshot, lastSeenAt: new Date(), botBlocked: false }, include: { profile: true },
      });
      return { user, isNew: false };
    }
    return { user: existing, isNew: false };
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const data: Prisma.UserCreateInput = {
        telegramId, ...snapshot, referralCode: randomCode(8),
        profile: { create: { displayName: [from.first_name, from.last_name].filter(Boolean).join(" ") || null } },
      };
      const user = await prisma.user.create({ data, include: { profile: true } });
      await audit({ userId: user.id, actor: telegramId, action: "ACCOUNT_CREATED", visible: true });
      return { user, isNew: true };
    } catch (e) {
      if (!isUniqueError(e)) throw e;
      const raced = await prisma.user.findUnique({ where: { telegramId }, include: { profile: true } });
      if (raced) return { user: raced, isNew: false };      // lost a race with another update
      // otherwise the generated referral code collided → retry with a new code
    }
  }
  throw new Error("Could not allocate a unique referral code");
}

export const effectiveReferrals = (u: Pick<User, "validReferralCount" | "bonusReferrals">) => u.validReferralCount + u.bonusReferrals;

/** Resolve "123456", "@name" or a referral code to a user. */
export async function findUserByRef(ref: string): Promise<UserWithProfile | null> {
  const r = ref.trim();
  if (!r) return null;
  if (/^\d{5,}$/.test(r)) return prisma.user.findUnique({ where: { telegramId: r }, include: { profile: true } });
  if (r.startsWith("@")) return prisma.user.findFirst({ where: { telegramUsername: { equals: r.slice(1), mode: "insensitive" } }, include: { profile: true } });
  return prisma.user.findUnique({ where: { referralCode: r.toUpperCase() }, include: { profile: true } });
}

export async function botLink(api: { getMe(): Promise<{ username?: string }> }, payload?: string): Promise<string> {
  const me = await getMe(api);
  return `https://t.me/${me.username}${payload ? `?start=${payload}` : ""}`;
}

let meCache: { username?: string } | null = null;
export async function getMe(api: { getMe(): Promise<{ username?: string }> }) {
  if (!meCache) meCache = await api.getMe();
  return meCache;
}
