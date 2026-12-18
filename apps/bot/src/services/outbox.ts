import { GrammyError, type Api } from "grammy";
import { prisma, type Notification } from "@hellborn/database";
import { type RichEntity } from "@hellborn/shared";
import { env, log } from "../config";
import { chunk, sleep } from "../lib/util";
import { compose, sendComposed, type Composed } from "../lib/ui";
import type { Rows } from "../lib/types";

export interface Enqueue {
  userId?: string;
  chatId: string;
  kind: string;
  /** Rich markup (see shared/richtext). Composed at enqueue time so emoji ids are frozen into the row. */
  markup?: string;
  composed?: Composed;
  vars?: Record<string, string>;
  rows?: Rows;
  media?: { type: string; fileId: string };
  batchId?: string;
  runAt?: Date;
}

async function toRow(i: Enqueue) {
  const c = i.composed ?? (await compose(i.markup ?? "", i.vars, i.rows ?? []));
  return {
    userId: i.userId, chatId: i.chatId, kind: i.kind, text: c.text,
    entities: (c.entities.length ? c.entities : undefined) as never,
    buttons: (c.rows.length ? c.rows : undefined) as never,
    mediaType: i.media?.type, mediaFileId: i.media?.fileId,
    batchId: i.batchId, nextAttemptAt: i.runAt ?? new Date(),
  };
}

export async function enqueue(i: Enqueue) {
  return prisma.notification.create({ data: await toRow(i) });
}

/** Bulk enqueue (broadcasts). The composed message is reused for all recipients. */
export async function enqueueBroadcast(
  recipients: Array<{ chatId: string; userId?: string }>, kind: string, composed: Composed,
  media: { type: string; fileId: string } | undefined, batchId: string,
) {
  let total = 0;
  for (const part of chunk(recipients, 1000)) {
    const base = await toRow({ chatId: "", kind, composed, media, batchId });
    const r = await prisma.notification.createMany({ data: part.map((p) => ({ ...base, chatId: p.chatId, userId: p.userId })) });
    total += r.count;
  }
  return total;
}

const BACKOFF_S = [10, 30, 120, 600];

async function claim(limit: number): Promise<Notification[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "Notification" SET status = 'SENDING', attempts = attempts + 1, "nextAttemptAt" = now()
    WHERE id IN (
      SELECT id FROM "Notification"
      WHERE status = 'PENDING' AND "nextAttemptAt" <= now()
      ORDER BY "nextAttemptAt" ASC LIMIT ${limit} FOR UPDATE SKIP LOCKED
    ) RETURNING id`;
  if (!rows.length) return [];
  return prisma.notification.findMany({ where: { id: { in: rows.map((r) => r.id) } }, orderBy: { createdAt: "asc" } });
}

async function deliver(api: Api, n: Notification) {
  const composed: Composed = {
    text: n.text, entities: (n.entities ?? []) as unknown as RichEntity[],
    rows: (n.buttons ?? []) as unknown as Rows, warnings: [], usedEmoji: [],
  };
  await sendComposed(api, n.chatId, composed, n.mediaFileId ? { media: { type: n.mediaType ?? "document", fileId: n.mediaFileId } } : {});
}

async function settle(api: Api, n: Notification): Promise<"ok" | "ratelimited" | "failed"> {
  try {
    await deliver(api, n);
    await prisma.notification.update({ where: { id: n.id }, data: { status: "SENT", sentAt: new Date(), lastError: null } });
    return "ok";
  } catch (e) {
    if (e instanceof GrammyError) {
      if (e.error_code === 429) {
        const wait = (e.parameters?.retry_after ?? 5) + 1;
        await prisma.notification.update({ where: { id: n.id }, data: { status: "PENDING", attempts: { decrement: 1 }, nextAttemptAt: new Date(Date.now() + wait * 1000) } });
        log.warn("outbox rate limited", { wait });
        await sleep(wait * 1000);
        return "ratelimited";
      }
      if (e.error_code === 403) { // blocked / kicked / deactivated
        if (n.userId) await prisma.user.update({ where: { id: n.userId }, data: { botBlocked: true } }).catch(() => null);
        await prisma.notification.update({ where: { id: n.id }, data: { status: "FAILED", lastError: `403 ${e.description}` } });
        return "failed";
      }
      if (e.error_code === 400 && /chat not found|user is deactivated|have no rights|not enough rights|PEER_ID_INVALID/i.test(e.description)) {
        await prisma.notification.update({ where: { id: n.id }, data: { status: "FAILED", lastError: `400 ${e.description}` } });
        return "failed";
      }
    }
    const message = e instanceof Error ? e.message : String(e);
    const terminal = n.attempts >= BACKOFF_S.length + 1;
    await prisma.notification.update({
      where: { id: n.id },
      data: terminal
        ? { status: "FAILED", lastError: message.slice(0, 500) }
        : { status: "PENDING", lastError: message.slice(0, 500), nextAttemptAt: new Date(Date.now() + BACKOFF_S[n.attempts - 1]! * 1000) },
    });
    return "failed";
  }
}

let running = false;

export function startOutbox(api: Api) {
  running = true;
  const gap = Math.ceil(1000 / env.OUTBOX_RATE_PER_SEC);
  // Anything stuck in SENDING from a crash goes back to PENDING.
  const recover = () => prisma.$executeRaw`UPDATE "Notification" SET status = 'PENDING' WHERE status = 'SENDING' AND "nextAttemptAt" < now() - interval '2 minutes'`.catch((err) => log.error("outbox recover failed", { err }));
  void recover();
  const recoverTimer = setInterval(recover, 60_000);

  void (async () => {
    while (running) {
      try {
        const batch = await claim(env.OUTBOX_RATE_PER_SEC);
        if (!batch.length) { await sleep(1000); continue; }
        for (let i = 0; i < batch.length; i++) {
          const res = await settle(api, batch[i]!);
          if (res === "ratelimited") {
            const rest = batch.slice(i + 1).map((b) => b.id);
            if (rest.length) await prisma.notification.updateMany({ where: { id: { in: rest } }, data: { status: "PENDING", attempts: { decrement: 1 } } });
            break;
          }
          await sleep(gap);
        }
      } catch (err) {
        log.error("outbox loop error", { err });
        await sleep(3000);
      }
    }
  })();
  return () => { running = false; clearInterval(recoverTimer); };
}

export async function batchProgress(batchId: string) {
  const g = await prisma.notification.groupBy({ by: ["status"], where: { batchId }, _count: { _all: true } });
  const out: Record<string, number> = { PENDING: 0, SENDING: 0, SENT: 0, FAILED: 0, CANCELLED: 0 };
  for (const r of g) out[r.status] = r._count._all;
  return out;
}

/** Convenience: tell one user something (queued, retried, rate-limited). */
export async function notifyUser(target: { id: string; telegramId: string }, kind: string, markup: string, rows: Rows = [], vars: Record<string, string> = {}) {
  return enqueue({ userId: target.id, chatId: target.telegramId, kind, markup, rows, vars });
}
