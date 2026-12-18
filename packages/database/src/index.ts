import { PrismaClient } from "@prisma/client";

const g = globalThis as unknown as { __hellbornPrisma?: PrismaClient };

export const prisma: PrismaClient =
  g.__hellbornPrisma ??
  new PrismaClient({ log: process.env.PRISMA_LOG === "1" ? ["query", "warn", "error"] : ["warn", "error"] });

if (process.env.NODE_ENV !== "production") g.__hellbornPrisma = prisma;

export * from "@prisma/client";
