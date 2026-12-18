import { GrammyError, type Bot } from "grammy";
import type { Message } from "grammy/types";
import { prisma } from "@hellborn/database";
import { escapeMarkup, isValidCustomEmojiId, type StoredMedia } from "@hellborn/shared";
import { cmd } from "../lib/commands";
import { argMarkup, compose, messageMarkup, say, sendComposed } from "../lib/ui";
import { chunk, isUniqueError } from "../lib/util";
import { invalidateEmoji } from "../services/emoji";
import { audit } from "../services/audit";
import type { BotContext } from "../lib/types";

const NAME = /^[a-z0-9_]{2,32}$/;

interface Found { id: string; char: string }

/** Real custom_emoji_ids from message entities (text or caption) and from custom-emoji stickers. Never from URLs. */
function collectEmoji(m: Message | undefined): Found[] {
  if (!m) return [];
  const out: Found[] = [];
  const text = m.text ?? m.caption ?? "";
  for (const e of (m.entities ?? m.caption_entities ?? [])) {
    if (e.type === "custom_emoji" && e.custom_emoji_id) out.push({ id: e.custom_emoji_id, char: text.slice(e.offset, e.offset + e.length) });
  }
  if (m.sticker?.custom_emoji_id) out.push({ id: m.sticker.custom_emoji_id, char: m.sticker.emoji ?? "" });
  return out.filter((f, i, a) => a.findIndex((x) => x.id === f.id) === i);
}

export function mediaOf(m: Message | undefined): StoredMedia | null {
  if (!m) return null;
  if (m.photo?.length) return { type: "photo", fileId: m.photo[m.photo.length - 1]!.file_id };
  if (m.animation) return { type: "animation", fileId: m.animation.file_id };
  if (m.video) return { type: "video", fileId: m.video.file_id };
  return null;
}

async function save(ctx: BotContext, name: string, f: Found, sticker?: { emoji?: string; set_name?: string; is_animated?: boolean; is_video?: boolean }) {
  return prisma.emoji.create({
    data: {
      name, customEmojiId: f.id, fallback: sticker?.emoji || f.char || "⭐", setName: sticker?.set_name ?? null,
      isAnimated: Boolean(sticker?.is_animated), isVideo: Boolean(sticker?.is_video), validatedAt: sticker ? new Date() : null, createdBy: String(ctx.from!.id),
    },
  });
}

const premiumNote = "ℹ️ Telegram only renders bot-sent custom emoji if the <b>bot owner has Telegram Premium</b> (or the bot has a Fragment username), and only in private/group/supergroup chats — not channels. Otherwise the plain fallback emoji is shown.";

export function register(bot: Bot<BotContext>) {
  cmd(bot, "addemoji", { perm: "EMOJIS", privateOnly: true }, async (ctx, args, media) => {
    const names = args.toLowerCase().split(/[\s,]+/).filter(Boolean);
    const found = collectEmoji(media);
    if (!found.length) return say(ctx, "💎 <b>Add Premium emoji</b>\n1. Send me a message containing the Premium emoji.\n2. Reply to it with <code>/addemoji crown</code>\n\nSeveral at once: reply to a message with 3 emoji using <code>/addemoji crown skull fire</code> (names in order).\nI read the real <code>custom_emoji_id</code> from the message — an emoji-pack link is not an id.");
    if (names.length !== found.length) return say(ctx, `I found <b>${found.length}</b> custom emoji in that message but got <b>${names.length}</b> name${names.length === 1 ? "" : "s"}. Give one name per emoji, in order.`);
    const bad = names.filter((n) => !NAME.test(n));
    if (bad.length || new Set(names).size !== names.length) return say(ctx, "Names: 2–32 chars of a-z, 0-9 or _, all different.");

    let stickers: Awaited<ReturnType<typeof ctx.api.getCustomEmojiStickers>> = [];
    try { stickers = await ctx.api.getCustomEmojiStickers(found.map((f) => f.id)); }
    catch (err) { return say(ctx, `❌ Telegram couldn't validate those ids: ${escapeMarkup(err instanceof Error ? err.message : String(err))}`); }

    const results: string[] = [];
    for (let i = 0; i < found.length; i++) {
      const f = found[i]!, name = names[i]!;
      if (!isValidCustomEmojiId(f.id)) { results.push(`❌ ${name}: malformed id`); continue; }
      const st = stickers.find((s) => s.custom_emoji_id === f.id);
      if (!st) { results.push(`❌ ${name}: Telegram says this emoji is unavailable`); continue; }
      try { await save(ctx, name, f, st); results.push(`✅ {emoji:${name}}`); }
      catch (e) {
        if (!isUniqueError(e)) throw e;
        const dup = await prisma.emoji.findFirst({ where: { OR: [{ name }, { customEmojiId: f.id }] } });
        results.push(`❌ ${name}: ${dup?.name === name ? "name already used" : `already saved as “${dup?.name}”`}`);
      }
    }
    invalidateEmoji();
    await audit({ actor: String(ctx.from!.id), action: "EMOJI_ADDED", metadata: { names } });
    return say(ctx, `${results.map((r) => (r.startsWith("✅") ? r.replace(/\{emoji:(\w+)\}/, (_, n: string) => `<code>{emoji:${n}}</code> saved`) : escapeMarkup(r))).join("\n")}\n\nUse them with /rich, /setwelcome, /broadcast …`);
  });

  cmd(bot, "importemojipack", { perm: "EMOJIS", privateOnly: true }, async (ctx, args) => {
    const [prefix = "", link = ""] = args.split(/\s+/);
    const setName = link.replace(/^https?:\/\/t\.me\/addemoji\//i, "").replace(/\?.*$/, "");
    if (!NAME.test(prefix) || !/^[A-Za-z0-9_]{3,64}$/.test(setName)) return say(ctx, "Usage: /importemojipack &lt;prefix&gt; &lt;https://t.me/addemoji/PackName&gt;\nAsks Telegram for the pack's stickers (<code>getStickerSet</code>) and saves each one's <b>real</b> custom_emoji_id as <code>prefix_1</code>, <code>prefix_2</code>… (max 50).");
    const set = await ctx.api.getStickerSet(setName).catch(() => null);
    if (!set || set.sticker_type !== "custom_emoji") return say(ctx, "❌ That isn't a custom emoji pack I can read.");
    let added = 0, skipped = 0;
    for (const [i, s] of set.stickers.slice(0, 50).entries()) {
      if (!s.custom_emoji_id) continue;
      try { await save(ctx, `${prefix}_${i + 1}`, { id: s.custom_emoji_id, char: s.emoji ?? "" }, s); added++; } catch (e) { if (!isUniqueError(e)) throw e; skipped++; }
    }
    invalidateEmoji();
    return say(ctx, `📦 Imported <b>${added}</b> emoji from “${escapeMarkup(set.title)}”${skipped ? ` (${skipped} already saved)` : ""}. See /emojis`);
  });

  cmd(bot, "emojis", { perm: "EMOJIS", privateOnly: true }, async (ctx) => {
    const rows = await prisma.emoji.findMany({ orderBy: { name: "asc" } });
    if (!rows.length) return say(ctx, "No Premium emoji saved yet. Reply to a message containing one with /addemoji &lt;name&gt;.");
    for (const part of chunk(rows, 40)) await say(ctx, part.map((e) => `{emoji:${e.name}} <code>${e.name}</code>`).join("\n"));
    return say(ctx, `💎 <b>${rows.length}</b> saved. ${premiumNote}\nManage visually in the website dashboard → Emoji.`);
  });

  cmd(bot, "removeemoji", { perm: "EMOJIS", privateOnly: true }, async (ctx, args) => {
    const name = args.toLowerCase().trim();
    const r = await prisma.emoji.deleteMany({ where: { name } });
    invalidateEmoji();
    if (r.count) await audit({ actor: String(ctx.from!.id), action: "EMOJI_REMOVED", metadata: { name } });
    return say(ctx, r.count ? `🗑 Removed <code>${escapeMarkup(name)}</code>.` : "Usage: /removeemoji &lt;name&gt; — no such emoji.");
  });

  cmd(bot, "setemoji", { perm: "EMOJIS", privateOnly: true }, async (ctx, args) => {
    const [name = "", action = "", ...rest] = args.split(/\s+/);
    const value = rest.join(" ").trim();
    const e = await prisma.emoji.findUnique({ where: { name: name.toLowerCase() } });
    const usage = "Usage:\n/setemoji &lt;name&gt; rename &lt;new_name&gt;\n/setemoji &lt;name&gt; fallback &lt;unicode emoji&gt;\n/setemoji &lt;name&gt; desc &lt;text&gt;";
    if (!e) return say(ctx, usage);
    if (action === "rename" && NAME.test(value)) {
      try { await prisma.emoji.update({ where: { id: e.id }, data: { name: value } }); } catch (x) { if (isUniqueError(x)) return say(ctx, "That name is taken."); throw x; }
    } else if (action === "fallback" && value && [...value].length <= 4) await prisma.emoji.update({ where: { id: e.id }, data: { fallback: value } });
    else if (action === "desc") await prisma.emoji.update({ where: { id: e.id }, data: { description: value || null } });
    else return say(ctx, usage);
    invalidateEmoji();
    return say(ctx, "✅ Emoji updated.");
  });

  const build = async (ctx: BotContext, media?: Message) => {
    const reply = media;
    const markup = argMarkup(ctx) || (reply ? messageMarkup(reply) : "");
    return { markup, media: mediaOf(reply) };
  };

  cmd(bot, "rich", { perm: "ADMIN" }, async (ctx, _a, reply) => {
    const { markup, media } = await build(ctx, reply);
    if (!markup) return say(ctx, "Usage: /rich &lt;message&gt;\nExample: <code>/rich Welcome {emoji:crown} to &lt;b&gt;THE HELLBORN EMPIRE&lt;/b&gt;</code>\nTags: b i u s code pre a spoiler blockquote · buttons: <code>{btn:Label|https://url}</code>\nYou can also reply to a message to re-send it with saved emoji expanded, or paste Premium emoji / use Telegram's own formatting directly.");
    const c = await compose(markup);
    await sendComposed(ctx.api, ctx.chat!.id, c, { media });
    if (c.warnings.length) await say(ctx, `⚠️ ${c.warnings.map(escapeMarkup).join("\n⚠️ ")}`);
  });

  cmd(bot, "richpreview", { perm: "ADMIN" }, async (ctx, _a, reply) => {
    const { markup, media } = await build(ctx, reply);
    if (!markup) return say(ctx, "Usage: /richpreview &lt;message&gt; — renders it and reports entity diagnostics without publishing anywhere.");
    const c = await compose(markup);
    const counts = c.entities.reduce<Record<string, number>>((a, e) => ((a[e.type] = (a[e.type] ?? 0) + 1), a), {});
    let verdict = "";
    if (c.entities.some((e) => e.type === "custom_emoji")) {
      try {
        const m = await ctx.api.sendMessage(ctx.chat!.id, c.text, { entities: c.entities as never, link_preview_options: { is_disabled: true } });
        await ctx.api.deleteMessage(ctx.chat!.id, m.message_id).catch(() => null);
        verdict = "✅ Telegram accepted the custom emoji entities.";
      } catch (e) {
        verdict = `❌ Telegram rejected custom emoji: ${e instanceof GrammyError ? escapeMarkup(e.description) : "error"}\n${premiumNote}`;
      }
    }
    await sendComposed(ctx.api, ctx.chat!.id, c, { media });
    return say(ctx, [
      "🔬 <b>Preview diagnostics</b>", `Length: ${c.text.length}/4096 (caption limit 1024)`,
      `Entities: ${c.entities.length ? Object.entries(counts).map(([k, v]) => `${k}×${v}`).join(", ") : "none"}`,
      `Buttons: ${c.rows.flat().length}`, c.usedEmoji.length ? `Saved emoji used: ${c.usedEmoji.join(", ")}` : null,
      verdict || null, ...c.warnings.map((w) => `⚠️ ${escapeMarkup(w)}`),
    ].filter(Boolean).join("\n"));
  });

  // ───────── message templates ─────────
  cmd(bot, "template", { perm: "SETTINGS", privateOnly: true }, async (ctx, args, reply) => {
    const [sub = "", name = ""] = args.split(/\s+/);
    const usage = "📝 <b>Templates</b>\n/template list\n/template save &lt;name&gt; &lt;message&gt;  (or reply to a message)\n/template edit &lt;name&gt; &lt;message&gt;\n/template preview &lt;name&gt;\n/template send &lt;name&gt; [chat id]\n/template delete &lt;name&gt;";
    const nm = name.toLowerCase();
    const body = () => {
      const full = argMarkup(ctx).replace(/^\s*\S+\s+\S+\s*/, "");
      return full || (reply ? messageMarkup(reply) : "");
    };
    switch (sub.toLowerCase()) {
      case "list": {
        const t = await prisma.messageTemplate.findMany({ where: { kind: { not: "DRAFT" } }, orderBy: { name: "asc" } });
        return say(ctx, t.length ? `📝 <b>Templates</b>\n${t.map((x) => `• <code>${escapeMarkup(x.name)}</code>${x.mediaFileId ? " 🖼" : ""}`).join("\n")}` : "No templates yet.");
      }
      case "save": case "edit": {
        if (!NAME.test(nm) || nm.startsWith("draft")) return say(ctx, usage);
        const b = body();
        if (!b) return say(ctx, usage);
        const m = mediaOf(reply);
        const exists = await prisma.messageTemplate.findUnique({ where: { name: nm } });
        if (sub === "save" && exists) return say(ctx, "That name exists — use /template edit.");
        if (sub === "edit" && !exists) return say(ctx, "No such template.");
        await prisma.messageTemplate.upsert({ where: { name: nm }, update: { body: b, ...(m ? { mediaType: m.type, mediaFileId: m.fileId } : {}), updatedBy: String(ctx.from!.id) }, create: { name: nm, body: b, kind: "CUSTOM", mediaType: m?.type, mediaFileId: m?.fileId, updatedBy: String(ctx.from!.id) } });
        const c = await compose(b);
        return say(ctx, `✅ Template <code>${nm}</code> saved.${c.warnings.length ? `\n⚠️ ${c.warnings.map(escapeMarkup).join("\n⚠️ ")}` : ""}\nPreview: /template preview ${nm}`);
      }
      case "preview": case "send": {
        const t = await prisma.messageTemplate.findUnique({ where: { name: nm } });
        if (!t) return say(ctx, "No such template.");
        const target = sub === "send" ? (args.split(/\s+/)[2] ?? String(ctx.chat!.id)) : String(ctx.chat!.id);
        const c = await compose(t.body, { name: "Preview", first_name: "Preview", username: "@preview" });
        await sendComposed(ctx.api, target, c, { media: t.mediaFileId ? { type: t.mediaType ?? "photo", fileId: t.mediaFileId } : null });
        return sub === "send" ? say(ctx, "✅ Sent.") : undefined;
      }
      case "delete": {
        const r = await prisma.messageTemplate.deleteMany({ where: { name: nm, kind: "CUSTOM" } });
        return say(ctx, r.count ? "🗑 Deleted." : "No such custom template.");
      }
      default: return say(ctx, usage);
    }
  });
}
