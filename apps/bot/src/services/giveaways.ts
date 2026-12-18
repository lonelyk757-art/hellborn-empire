import type { Api } from "grammy";
import { prisma, type Giveaway, type File } from "@hellborn/database";
import { escapeMarkup, formatDuration, formatUtc } from "@hellborn/shared";
import { log } from "../config";
import { secureShuffle, displayName } from "../lib/util";
import { btn, compose, sendComposed } from "../lib/ui";
import { audit } from "./audit";
import { nextSeq } from "./sequence";
import { scheduleJob, cancelJob, registerJob } from "./jobs";
import { enqueue } from "./outbox";
import { announceTargets } from "./files";
import { botLink } from "./users";
import type { Rows } from "../lib/types";

type G = Giveaway & { file: File };

export function giveawayText(g: G, state: "ACTIVE" | "ENDED" | "CANCELLED", winners: string[] = []) {
  const head = state === "ACTIVE" ? "🎁 <b>FILE GIVEAWAY</b>" : state === "ENDED" ? "🏆 <b>GIVEAWAY ENDED</b>" : "🚫 <b>GIVEAWAY CANCELLED</b>";
  const remaining = g.endsAt.getTime() - Date.now();
  const lines = [
    `${head}  <code>#${g.number}</code>`, "",
    `📂 Prize: <b>${escapeMarkup(g.file.title)}</b>`,
    `👥 Winners: <b>${g.winnerCount}</b>   🎟 Entries: <b>${g.entryCount}</b>`,
  ];
  if (state === "ACTIVE") lines.push(`⏳ Ends in <b>${formatDuration(remaining)}</b> (${formatUtc(g.endsAt)})`);
  if (state === "ENDED") lines.push("", winners.length ? `🏆 <b>Winners</b>\n${winners.map((w) => `• ${escapeMarkup(w)}`).join("\n")}` : "No valid entries — no winners.");
  return lines.join("\n");
}

const joinRows = (g: Giveaway): Rows => [[btn.cb(`🎉 Join giveaway (${g.entryCount})`, `gw:join:${g.id}`)]];

async function load(id: string): Promise<G | null> {
  return prisma.giveaway.findUnique({ where: { id }, include: { file: true } });
}

export async function createGiveaway(api: Api, opts: { by: string; fileId: string; winners: number; durationMs: number; title?: string; originChatId?: string }) {
  const file = await prisma.file.findFirst({ where: { id: opts.fileId, deletedAt: null } });
  if (!file) throw new Error("File not found");
  const number = await nextSeq("giveaway");
  const endsAt = new Date(Date.now() + opts.durationMs);
  const g = await prisma.giveaway.create({
    data: { number, title: opts.title ?? file.title, fileId: file.id, winnerCount: opts.winners, endsAt, createdBy: opts.by },
    include: { file: true },
  });
  await scheduleJob("GIVEAWAY_END", endsAt, { giveawayId: g.id }, `giveaway:${g.id}`);
  await audit({ actor: opts.by, action: "GIVEAWAY_CREATED", entityType: "Giveaway", entityId: g.id, metadata: { winners: opts.winners, endsAt } });

  const targets = new Set<string>();
  if (opts.originChatId) targets.add(opts.originChatId);
  for (const grp of await announceTargets("giveaways")) targets.add(grp.chatId);
  let primary = true;
  for (const chatId of targets) {
    try {
      const c = await compose(giveawayText(g, "ACTIVE"), {}, joinRows(g));
      const msg = await sendComposed(api, chatId, c);
      await audit({ action: "GIVEAWAY_ANNOUNCED", entityType: "Giveaway", entityId: g.id, metadata: { chatId, messageId: msg.message_id } });
      if (primary) { await prisma.giveaway.update({ where: { id: g.id }, data: { announceChatId: chatId, announceMessageId: msg.message_id } }); primary = false; }
    } catch (err) { log.warn("giveaway announce failed", { chatId, err }); }
  }
  return g;
}

/** Rewrites every announcement post of a giveaway (countdown refresh, final result). */
async function refreshPosts(api: Api, g: G, state: "ACTIVE" | "ENDED" | "CANCELLED", winners: string[] = []) {
  const posts = await prisma.activityLog.findMany({ where: { action: "GIVEAWAY_ANNOUNCED", entityId: g.id }, orderBy: { createdAt: "asc" }, take: 25 });
  const c = await compose(giveawayText(g, state, winners), {}, state === "ACTIVE" ? joinRows(g) : []);
  for (const p of posts) {
    const meta = p.metadata as { chatId: string; messageId: number } | null;
    if (!meta) continue;
    try {
      await api.editMessageText(meta.chatId, meta.messageId, c.text, { entities: c.entities as never, reply_markup: c.rows.length ? ({ inline_keyboard: c.rows } as never) : undefined });
    } catch (err) {
      if (!/not modified/i.test(String((err as Error).message))) log.debug("giveaway post edit failed", { chatId: meta.chatId });
    }
  }
}

export type JoinResult = "joined" | "already" | "closed" | "inactive";

export async function joinGiveaway(giveawayId: string, userId: string): Promise<JoinResult> {
  const g = await prisma.giveaway.findUnique({ where: { id: giveawayId } });
  if (!g || g.status !== "ACTIVE" || g.endsAt <= new Date()) return "closed";
  const u = await prisma.user.findUnique({ where: { id: userId } });
  if (!u || u.status !== "ACTIVE") return "inactive";
  try {
    await prisma.$transaction([
      prisma.giveawayEntry.create({ data: { giveawayId, userId } }),                 // UNIQUE(giveawayId,userId) blocks duplicates
      prisma.giveaway.update({ where: { id: giveawayId }, data: { entryCount: { increment: 1 } } }),
    ]);
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return "already";
    throw e;
  }
  await audit({ userId, action: "GIVEAWAY_JOINED", entityType: "Giveaway", entityId: giveawayId, visible: true });
  return "joined";
}

/** Idempotent: only the call that flips ACTIVE→ENDED picks winners. */
export async function endGiveaway(api: Api, giveawayId: string, by = "timer") {
  const flipped = await prisma.giveaway.updateMany({ where: { id: giveawayId, status: "ACTIVE" }, data: { status: "ENDED", endedAt: new Date() } });
  if (flipped.count !== 1) return null;
  await cancelJob(`giveaway:${giveawayId}`);
  const g = (await load(giveawayId))!;

  const entries = await prisma.giveawayEntry.findMany({ where: { giveawayId, user: { status: "ACTIVE", botBlocked: false } }, include: { user: { include: { profile: true } } } });
  const winners = secureShuffle(entries).slice(0, g.winnerCount);
  if (winners.length) {
    await prisma.$transaction(async (tx) => {
      for (const w of winners) {
        await tx.giveawayWinner.create({ data: { giveawayId, userId: w.userId } });
        await tx.fileUnlock.upsert({
          where: { userId_fileId: { userId: w.userId, fileId: g.fileId } },
          update: {}, create: { userId: w.userId, fileId: g.fileId, method: "GIVEAWAY" },
        });
      }
    });
  }
  const link = await botLink(api);
  for (const w of winners) {
    await enqueue({
      userId: w.userId, chatId: w.user.telegramId, kind: "GIVEAWAY_WIN",
      markup: `🏆 <b>YOU WON!</b>\nGiveaway <code>#${g.number}</code> — <b>${escapeMarkup(g.file.title)}</b> is yours.`,
      rows: [[btn.cb("📥 Get my prize", `f:g:${g.fileId}`)], [btn.url("Open bot", link)]],
    });
    await audit({ userId: w.userId, action: "GIVEAWAY_WON", entityType: "Giveaway", entityId: g.id, visible: true });
  }
  await prisma.giveawayWinner.updateMany({ where: { giveawayId, notifiedAt: null }, data: { notifiedAt: new Date() } });
  await audit({ actor: by, action: "GIVEAWAY_ENDED", entityType: "Giveaway", entityId: g.id, metadata: { winners: winners.length, entries: entries.length } });
  await refreshPosts(api, g, "ENDED", winners.map((w) => displayName(w.user)));
  return { giveaway: g, winners };
}

export async function cancelGiveaway(api: Api, giveawayId: string, by: string) {
  const r = await prisma.giveaway.updateMany({ where: { id: giveawayId, status: "ACTIVE" }, data: { status: "CANCELLED", endedAt: new Date() } });
  if (r.count !== 1) return false;
  await cancelJob(`giveaway:${giveawayId}`);
  const g = await load(giveawayId);
  if (g) await refreshPosts(api, g, "CANCELLED");
  await audit({ actor: by, action: "GIVEAWAY_CANCELLED", entityType: "Giveaway", entityId: giveawayId });
  return true;
}

export async function resolveGiveaway(ref: string) {
  const n = Number(ref.replace("#", ""));
  return Number.isInteger(n) && n > 0 ? prisma.giveaway.findUnique({ where: { number: n }, include: { file: true } }) : prisma.giveaway.findUnique({ where: { id: ref }, include: { file: true } });
}

export function registerGiveawayJobs(api: Api) {
  registerJob("GIVEAWAY_END", async (p) => { await endGiveaway(api, String(p["giveawayId"])); });

  // Countdown refresh for live giveaways (every 5 min, small batches to stay within edit limits)
  setInterval(async () => {
    try {
      const live = await prisma.giveaway.findMany({ where: { status: "ACTIVE", endsAt: { gt: new Date() } }, include: { file: true }, take: 10 });
      for (const g of live) await refreshPosts(api, g, "ACTIVE");
    } catch (err) { log.error("giveaway refresh failed", { err }); }
  }, 5 * 60_000);
}

/** After a restart, make sure every ACTIVE giveaway has a pending job (covers crash between create+schedule). */
export async function recoverGiveaways() {
  const active = await prisma.giveaway.findMany({ where: { status: "ACTIVE" } });
  for (const g of active) await scheduleJob("GIVEAWAY_END", g.endsAt, { giveawayId: g.id }, `giveaway:${g.id}`).catch(() => null);
  return active.length;
}
