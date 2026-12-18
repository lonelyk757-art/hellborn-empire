import { prisma } from "@hellborn/database";

/** Atomically allocates the next human-friendly number (request #, giveaway #). */
export async function nextSeq(key: string): Promise<number> {
  const row = await prisma.sequence.upsert({
    where: { key },
    update: { value: { increment: 1 } },
    create: { key, value: 1 },
  });
  return row.value;
}
