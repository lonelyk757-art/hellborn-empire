import type { Api } from "grammy";
import { prisma } from "@hellborn/database";
import { escapeMarkup } from "@hellborn/shared";
import { getSetting } from "./settings";
import { gatesFor, missingGates } from "./gates";
import { notifyUser } from "./outbox";
import { audit } from "./audit";
import { displayName } from "../lib/util";
import { btn } from "../lib/ui";
import { botLink, effectiveReferrals, type UserWithProfile } from "./users";

/**
 * Records that `referred` (a user created in this very /start) arrived through `code`.
 * Anti-fraud rules enforced here:
 *  - self-referral, unknown/inactive referrer, and duplicate credit (referredId is UNIQUE) are ignored/rejected
 *  - only brand-new accounts can be referred (caller passes isNew)
 *  - per-referrer hourly velocity limit
 * The referral stays PENDING until the new user passes the global join gates, then becomes VALID.
 */
export async function attachReferral(api: Api, referred: UserWithProfile, code: string): Promise<"pending" | "valid" | "ignored" | "rejected"> {
  const referrer = await prisma.user.findUnique({ where: { referralCode: code.toUpperCase() } });
  if (!referrer || referrer.id === referred.id) return "ignored";
  const exists = await prisma.referral.findUnique({ where: { referredId: referred.id } });
  if (exists) return "ignored";

  const limit = await getSetting<number>("referral.velocity_per_hour");
  const recent = await prisma.referral.count({ where: { referrerId: referrer.id, createdAt: { gt: new Date(Date.now() - 3_600_000) } } });
  const rejectReason = referrer.status !== "ACTIVE" ? "referrer_inactive" : recent >= limit ? "velocity_limit" : null;

  try {
    await prisma.referral.create({
      data: { referrerId: referrer.id, referredId: referred.id, status: rejectReason ? "REJECTED" : "PENDING", rejectReason },
    });
  } catch { return "ignored"; } // unique race = duplicate credit prevented
  await audit({ userId: referrer.id, action: rejectReason ? "REFERRAL_REJECTED" : "REFERRAL_JOINED", entityType: "User", entityId: referred.id, metadata: { reason: rejectReason }, visible: !rejectReason });
  if (rejectReason) return "rejected";
  return (await tryValidateReferral(api, referred.id)) ? "valid" : "pending";
}

/** Promotes a PENDING referral to VALID once the referred user satisfies the join gates. Idempotent. */
export async function tryValidateReferral(api: Api, referredUserId: string): Promise<boolean> {
  const ref = await prisma.referral.findUnique({ where: { referredId: referredUserId }, include: { referred: true, referrer: { include: { profile: true } } } });
  if (!ref || ref.status !== "PENDING") return false;
  const needGates = await getSetting<boolean>("referral.require_gates");
  if (needGates) {
    const gates = await gatesFor();
    if (gates.length && (await missingGates(api, ref.referred.telegramId)).length) return false;
  }
  if (ref.referred.status !== "ACTIVE") return false;

  const before = effectiveReferrals(ref.referrer);
  const won = await prisma.$transaction(async (tx) => {
    const r = await tx.referral.updateMany({ where: { id: ref.id, status: "PENDING" }, data: { status: "VALID", validatedAt: new Date() } });
    if (r.count !== 1) return false; // someone else validated it first → no double credit
    await tx.user.update({ where: { id: ref.referrerId }, data: { validReferralCount: { increment: 1 } } });
    return true;
  });
  if (!won) return false;

  const after = before + 1;
  await audit({ userId: ref.referrerId, action: "REFERRAL_VALID", entityType: "User", entityId: referredUserId, visible: true });
  if (ref.referrer.profile?.notifyReferrals !== false) {
    const unlocked = await prisma.file.findMany({
      where: { isPublished: true, isAvailable: true, deletedAt: null, requiredReferrals: { gt: before, lte: after } },
      select: { id: true, title: true }, take: 10,
    });
    const rows = unlocked.map((f) => [btn.cb(`🔓 Get ${f.title.slice(0, 30)}`, `f:g:${f.id}`)]);
    const lines = unlocked.length ? `\n\n🔓 <b>Unlocked:</b>\n${unlocked.map((f) => `• ${escapeMarkup(f.title)}`).join("\n")}` : "";
    await notifyUser(ref.referrer, "REFERRAL_REWARD",
      `🕷 <b>New valid referral!</b>\n${escapeMarkup(displayName(ref.referred))} joined the Empire through your link.\nYou now have <b>${after}</b> referral${after === 1 ? "" : "s"}.${lines}`, rows);
  }
  return true;
}

export async function referralLink(api: Api, code: string) {
  return botLink(api, `r_${code}`);
}

export async function referralStats(userId: string) {
  const [valid, pending, rejected] = await Promise.all([
    prisma.referral.count({ where: { referrerId: userId, status: "VALID" } }),
    prisma.referral.count({ where: { referrerId: userId, status: "PENDING" } }),
    prisma.referral.count({ where: { referrerId: userId, status: "REJECTED" } }),
  ]);
  return { valid, pending, rejected };
}

export async function leaderboard(limit = 10) {
  const rows = await prisma.user.findMany({
    where: { status: "ACTIVE", validReferralCount: { gt: 0 } },
    orderBy: [{ validReferralCount: "desc" }, { createdAt: "asc" }], take: limit, include: { profile: true },
  });
  return rows.map((u, i) => ({ rank: i + 1, name: u.profile?.handle ? `@${u.profile.handle}` : displayName(u), count: u.validReferralCount }));
}
