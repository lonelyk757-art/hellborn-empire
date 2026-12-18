import type { Permission } from "@hellborn/shared";
import type { BotContext } from "./types";

export type Need = Permission | "OWNER" | "ADMIN";

export function can(ctx: BotContext, need: Need): boolean {
  if (ctx.isOwner) return true;
  if (need === "OWNER") return false;
  if (!ctx.adminRow) return false;
  if (need === "ADMIN") return true;
  return ctx.perms.has(need);
}
export const isStaff = (ctx: BotContext) => ctx.isOwner || Boolean(ctx.adminRow);
