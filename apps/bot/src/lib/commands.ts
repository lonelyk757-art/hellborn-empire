import type { Bot } from "grammy";
import type { Message } from "grammy/types";
import { can, type Need } from "./auth";
import type { BotContext } from "./types";

export interface CmdOpts {
  perm?: Need;
  /** Only allowed in private chat (default for user-facing account commands). */
  privateOnly?: boolean;
  /** Also trigger when the command is the caption of a media message. */
  caption?: boolean;
  usage?: string;
}
export type CmdFn = (ctx: BotContext, args: string, media?: Message) => Promise<unknown>;

const DENY = "⛔ You don't have permission to use this command.";

/**
 * Registers a command. `media` is the replied-to message (or the message itself when the command was
 * sent as a media caption), so handlers can treat "reply to a file" and "send file with caption" the same.
 */
export function cmd(bot: Bot<BotContext>, names: string | string[], opts: CmdOpts, fn: CmdFn) {
  const list = (Array.isArray(names) ? names : [names]);
  const guard = async (ctx: BotContext, args: string, media?: Message) => {
    if (opts.perm && !can(ctx, opts.perm)) return ctx.reply(DENY);
    if (opts.privateOnly && ctx.chat?.type !== "private") {
      return ctx.reply("🔒 Please use this command in a private chat with me.");
    }
    return fn(ctx, args, media);
  };
  bot.command(list, (ctx) => guard(ctx, String(ctx.match ?? "").trim(), ctx.message?.reply_to_message));

  if (opts.caption) {
    const re = new RegExp(`^/(${list.join("|")})(?:@\\w+)?(?:\\s+([\\s\\S]*))?$`, "i");
    bot.on("message:caption", async (ctx, next) => {
      const m = re.exec(ctx.message.caption.trim());
      if (!m) return next();
      return guard(ctx, (m[2] ?? "").trim(), ctx.message);
    });
  }
}

/** Callback-query router: `bot.callbackQuery(/^prefix:/)` with a tidy ack + permission check. */
export function cb(bot: Bot<BotContext>, pattern: RegExp, perm: Need | undefined, fn: (ctx: BotContext, m: RegExpMatchArray) => Promise<unknown>) {
  bot.callbackQuery(pattern, async (ctx) => {
    if (perm && !can(ctx, perm)) return ctx.answerCallbackQuery({ text: "⛔ Not allowed.", show_alert: true });
    const m = ctx.match as unknown as RegExpMatchArray;
    return fn(ctx, m);
  });
}
