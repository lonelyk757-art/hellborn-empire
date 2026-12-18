import { prisma } from "@hellborn/database";
import { log } from "../config";

interface LogInput {
  actor?: string;
  userId?: string;
  action: string;
  entityType?: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
  /** Shown to the user in /history and on the website. */
  visible?: boolean;
}

export async function audit(i: LogInput): Promise<void> {
  try {
    await prisma.activityLog.create({
      data: {
        actorTelegramId: i.actor, userId: i.userId, action: i.action,
        entityType: i.entityType, entityId: i.entityId,
        metadata: (i.metadata ?? undefined) as never, userVisible: i.visible ?? false,
      },
    });
  } catch (err) {
    log.error("audit write failed", { err, action: i.action });
  }
}
