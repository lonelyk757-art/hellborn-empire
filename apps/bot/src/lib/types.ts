import type { Context } from "grammy";
import type { User, UserProfile, Admin } from "@hellborn/database";
import type { Permission } from "@hellborn/shared";

export interface BotContext extends Context {
  dbUser?: User & { profile: UserProfile | null };
  adminRow?: Admin | null;
  isNewUser?: boolean;
  isOwner: boolean;
  perms: Set<Permission>;
}

export type Btn = {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
  switch_inline_query?: string;
  icon_custom_emoji_id?: string;
};
export type Rows = Btn[][];
