import { prisma, type ScheduledJob } from "@hellborn/database";
import { log } from "../config";
import { sleep } from "../lib/util";

type Handler = (payload: Record<string, unknown>, job: ScheduledJob) => Promise<void>;
const handlers = new Map<string, Handler>();
export const registerJob = (type: string, h: Handler) => { handlers.set(type, h); };

/** Idempotent when dedupeKey is supplied (e.g. "giveaway:<id>"). */
export async function scheduleJob(type: string, runAt: Date, payload: Record<string, unknown>, dedupeKey?: string) {
  if (dedupeKey) {
    return prisma.scheduledJob.upsert({
      where: { dedupeKey }, update: { runAt, payload: payload as never, status: "PENDING", lockedAt: null },
      create: { type, runAt, payload: payload as never, dedupeKey },
    });
  }
  return prisma.scheduledJob.create({ data: { type, runAt, payload: payload as never } });
}

export const cancelJob = (dedupeKey: string) =>
  prisma.scheduledJob.updateMany({ where: { dedupeKey, status: { in: ["PENDING", "RUNNING"] } }, data: { status: "CANCELLED" } });

async function claim(limit: number): Promise<ScheduledJob[]> {
  const ids = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "ScheduledJob" SET status = 'RUNNING', "lockedAt" = now(), attempts = attempts + 1, "updatedAt" = now()
    WHERE id IN (
      SELECT id FROM "ScheduledJob" WHERE status = 'PENDING' AND "runAt" <= now()
      ORDER BY "runAt" ASC LIMIT ${limit} FOR UPDATE SKIP LOCKED
    ) RETURNING id`;
  return ids.length ? prisma.scheduledJob.findMany({ where: { id: { in: ids.map((i) => i.id) } } }) : [];
}

/**
 * Durable scheduler: jobs live in PostgreSQL, so giveaways still close after a restart or crash.
 * Jobs stuck in RUNNING for > 5 minutes (process died mid-job) are retried; handlers must be idempotent.
 */
export function startScheduler() {
  let running = true;
  void (async () => {
    while (running) {
      try {
        await prisma.$executeRaw`UPDATE "ScheduledJob" SET status = 'PENDING', "updatedAt" = now() WHERE status = 'RUNNING' AND "lockedAt" < now() - interval '5 minutes'`;
        for (const job of await claim(10)) {
          const h = handlers.get(job.type);
          try {
            if (!h) throw new Error(`No handler for job type ${job.type}`);
            await h(job.payload as Record<string, unknown>, job);
            await prisma.scheduledJob.update({ where: { id: job.id }, data: { status: "DONE", lastError: null } });
          } catch (err) {
            log.error("job failed", { err, job: job.id, type: job.type });
            const msg = err instanceof Error ? err.message : String(err);
            const dead = job.attempts >= 5;
            await prisma.scheduledJob.update({
              where: { id: job.id },
              data: dead ? { status: "FAILED", lastError: msg.slice(0, 500) } : { status: "PENDING", lastError: msg.slice(0, 500), runAt: new Date(Date.now() + 30_000 * job.attempts) },
            });
          }
        }
      } catch (err) { log.error("scheduler loop error", { err }); }
      await sleep(5000);
    }
  })();
  return () => { running = false; };
}
