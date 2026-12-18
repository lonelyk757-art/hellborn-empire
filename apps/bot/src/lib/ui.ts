import { GrammyError, type Api } from "grammy";
import { parseRich, extractButtons, entitiesToMarkup, MAX_CAPTION_LENGTH, MAX_MESSAGE_LENGTH, type RichEntity, type StoredMedia } from "@hellborn/shared";
import { loadEmojiCache } from "../services/emoji";
import { log } from "../config";
import type { BotContext, Btn, Rows } from "./types";

export interface Composed { text: string; entities: RichEntity[]; rows: Rows; warnings: string[]; usedEmoji: string[] }

export const btn = {
  cb: (text: string, data: string): Btn => ({ text, callback_data: data }),
  url: (text: string, url: string): Btn => ({ text, url }),
  web: (text: string, url: string): Btn => ({ text, web_app: { url } }),
};

/** Markup → text + entities + inline keyboard rows. Saved custom emoji are resolved here. */
export async function compose(markup: string, vars: Record<string, string> = {}, extraRows: Rows = []): Promise<Composed> {
  const emojis = await loadEmojiCache();
  const { markup: body, rows: spec, warnings: bw } = extractButtons(markup);
  const parsed = parseRich(body, { resolveEmoji: (n) => emojis.get(n), vars });
  const rows: Rows = spec.map((r) =>
    r.map((b) => {
      const icon = b.iconEmojiName ? emojis.get(b.iconEmojiName)?.id : undefined;
      return { text: b.text, url: b.url, ...(icon ? { icon_custom_emoji_id: icon } : {}) } as Btn;
    }),
  );
  return {
    text: parsed.text.trim() ? parsed.text : "…",
    entities: parsed.entities,
    rows: [...rows, ...extraRows],
    warnings: [...bw, ...parsed.warnings],
    usedEmoji: parsed.usedEmojiNames,
  };
}

const isEntityError = (e: unknown) =>
  e instanceof GrammyError && e.error_code === 400 && /entit|custom emoji|can't parse|icon/i.test(e.description);

const stripCustom = (c: Composed): Composed => ({
  ...c,
  entities: c.entities.filter((e) => e.type !== "custom_emoji"),
  rows: c.rows.map((r) => r.map(({ icon_custom_emoji_id: _drop, ...rest }) => rest)),
});

const markupOf = (rows: Rows) => (rows.length ? { inline_keyboard: rows } : undefined);

export interface SendOpts { media?: StoredMedia | { type: string; fileId: string } | null; replyTo?: number; protect?: boolean; threadId?: number; silent?: boolean }

/**
 * Sends a composed message. If Telegram rejects custom-emoji entities (bot owner without Premium,
 * channel target, …) it transparently retries with the plain fallback emoji.
 */
export async function sendComposed(api: Api, chatId: string | number, c: Composed, o: SendOpts = {}) {
  const attempt = async (cc: Composed) => {
    const base = {
      reply_markup: markupOf(cc.rows) as never,
      protect_content: o.protect,
      disable_notification: o.silent,
      ...(o.replyTo ? { reply_parameters: { message_id: o.replyTo, allow_sending_without_reply: true } } : {}),
      ...(o.threadId ? { message_thread_id: o.threadId } : {}),
    };
    const media = o.media;
    if (media && cc.text.length <= MAX_CAPTION_LENGTH) {
      const extra = { ...base, caption: cc.text === "…" ? undefined : cc.text, caption_entities: cc.entities as never };
      switch (media.type) {
        case "photo": return api.sendPhoto(chatId, media.fileId, extra);
        case "animation": return api.sendAnimation(chatId, media.fileId, extra);
        case "video": return api.sendVideo(chatId, media.fileId, extra);
        case "audio": return api.sendAudio(chatId, media.fileId, extra);
        case "voice": return api.sendVoice(chatId, media.fileId, extra);
        default: return api.sendDocument(chatId, media.fileId, extra);
      }
    }
    if (media) { // caption too long: media first, text after
      await sendComposed(api, chatId, { text: "…", entities: [], rows: [], warnings: [], usedEmoji: [] }, { ...o, media });
    }
    const text = cc.text.length > MAX_MESSAGE_LENGTH ? cc.text.slice(0, MAX_MESSAGE_LENGTH - 1) + "…" : cc.text;
    return api.sendMessage(chatId, text, { ...base, entities: cc.entities as never, link_preview_options: { is_disabled: true } });
  };
  try { return await attempt(c); }
  catch (e) {
    if (isEntityError(e) && (c.entities.some((x) => x.type === "custom_emoji") || c.rows.flat().some((b) => b.icon_custom_emoji_id))) {
      log.warn("custom emoji rejected by Telegram; retrying with fallback", { chatId: String(chatId) });
      return attempt(stripCustom(c));
    }
    throw e;
  }
}

/** Reply in the current chat using markup. */
export async function say(ctx: BotContext, markup: string, rows: Rows = [], vars: Record<string, string> = {}, o: SendOpts = {}) {
  const c = await compose(markup, vars, rows);
  return sendComposed(ctx.api, ctx.chat!.id, c, { ...o, threadId: o.threadId ?? (ctx.msg as { message_thread_id?: number } | undefined)?.message_thread_id });
}

/**
 * Show a "screen": edits the message that carried the pressed button, otherwise sends a new message.
 * Keeps menus feeling like one app instead of a stream of messages.
 */
export async function screen(ctx: BotContext, markup: string, rows: Rows = [], vars: Record<string, string> = {}) {
  const c = await compose(markup, vars, rows);
  const msg = ctx.callbackQuery?.message;
  if (!msg) return sendComposed(ctx.api, ctx.chat!.id, c);
  const hasMedia = "photo" in msg || "animation" in msg || "video" in msg || "document" in msg;
  const edit = async (cc: Composed) =>
    hasMedia
      ? ctx.api.editMessageCaption(msg.chat.id, msg.message_id, { caption: cc.text, caption_entities: cc.entities as never, reply_markup: markupOf(cc.rows) as never })
      : ctx.api.editMessageText(msg.chat.id, msg.message_id, cc.text, { entities: cc.entities as never, reply_markup: markupOf(cc.rows) as never, link_preview_options: { is_disabled: true } });
  try { return await edit(c); }
  catch (e) {
    if (e instanceof GrammyError && /not modified/i.test(e.description)) return;
    if (isEntityError(e)) { try { return await edit(stripCustom(c)); } catch { /* fall through */ } }
    return sendComposed(ctx.api, ctx.chat!.id, c);
  }
}

// ───────── turning an incoming command message into markup (supports native formatting) ─────────
const FORMATTING = new Set(["bold", "italic", "underline", "strikethrough", "code", "pre", "text_link", "spoiler", "blockquote", "expandable_blockquote", "custom_emoji"]);

/**
 * Markup for the text of a message. If the author used Telegram's own formatting (including pasted Premium
 * emoji) it is converted to markup; otherwise the raw text is used so typed <b>tags</b> and {placeholders} work.
 */
export function markupFromText(text: string, entities: Array<{ type: string; offset: number; length: number; url?: string; language?: string; custom_emoji_id?: string }> = []): string {
  const fmt = entities.filter((e) => FORMATTING.has(e.type));
  return fmt.length ? entitiesToMarkup(text, fmt as RichEntity[]) : text;
}

/** Markup of the text after "/command " in the current message (works for text and captions). */
export function argMarkup(ctx: BotContext): string {
  const m = ctx.message;
  if (!m) return "";
  const text = m.text ?? m.caption ?? "";
  const ents = (m.entities ?? m.caption_entities ?? []) as Array<{ type: string; offset: number; length: number }>;
  const cmd = ents.find((e) => e.type === "bot_command" && e.offset === 0);
  const afterCmd = cmd ? cmd.length : 0;
  const lead = text.slice(afterCmd).length - text.slice(afterCmd).trimStart().length;
  const start = afterCmd + lead;
  const shifted = ents.filter((e) => e.offset >= start).map((e) => ({ ...e, offset: e.offset - start }));
  return markupFromText(text.slice(start).trimEnd(), shifted);
}

/** Markup of a whole (replied-to) message. */
export function messageMarkup(m: { text?: string; caption?: string; entities?: unknown[]; caption_entities?: unknown[] }): string {
  const text = m.text ?? m.caption ?? "";
  return markupFromText(text, (m.entities ?? m.caption_entities ?? []) as never);
}
