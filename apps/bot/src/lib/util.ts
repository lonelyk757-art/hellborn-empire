import { randomBytes, randomInt } from "node:crypto";
import type { User, UserProfile } from "@hellborn/database";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function randomCode(len = 8): string {
  const bytes = randomBytes(len);
  let s = "";
  for (let i = 0; i < len; i++) s += ALPHABET[bytes[i]! % ALPHABET.length];
  return s;
}

/** Unbiased Fisher–Yates using a CSPRNG. */
export function secureShuffle<T>(input: T[]): T[] {
  const a = [...input];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

type WithProfile = User & { profile?: UserProfile | null };
export function displayName(u: WithProfile): string {
  const full = [u.firstName, u.lastName].filter(Boolean).join(" ");
  return u.profile?.displayName || full || (u.telegramUsername ? `@${u.telegramUsername}` : `User ${u.telegramId}`);
}

export const fmtDate = (d: Date) => d.toISOString().slice(0, 10);
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function formatBytes(n?: bigint | number | null): string {
  if (n == null) return "—";
  let v = Number(n);
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
}

/** Prisma unique-constraint violation? */
export const isUniqueError = (e: unknown) => typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";

/** Short, typeable reference for a cuid (last 8 chars are random). */
export const shortId = (id: string) => id.slice(-8);
export const progressBar = (have: number, need: number, width = 10) => {
  const filled = need <= 0 ? width : Math.min(width, Math.floor((have / need) * width));
  return "▰".repeat(filled) + "▱".repeat(width - filled);
};
