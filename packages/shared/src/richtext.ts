/**
 * Rich-text engine.
 *
 * Admins write a small HTML-like markup (plus {placeholders}); this module turns it into
 * `text` + Telegram `entities` (UTF-16 offsets, exactly what the Bot API expects), so custom
 * Premium emoji, bold, links etc. can be mixed freely and sent with `entities` / `caption_entities`
 * instead of fragile parse_mode escaping.
 *
 * Supported markup
 *   <b> <i> <u> <s> <code> <pre lang="x"> <a href="https://…"> <spoiler> <blockquote [expandable]>
 *   <emoji id="5368324170671202286">🔥</emoji>        explicit custom emoji
 *   {emoji:crown}                                      saved custom emoji (resolved via callback)
 *   {user} {group} …                                   variables (plain text, never parsed as markup)
 *   {btn:Label|https://url|emojiName}  {row}           inline URL buttons (see extractButtons)
 */

export interface RichEntity {
  type:
    | "bold" | "italic" | "underline" | "strikethrough" | "code" | "pre"
    | "text_link" | "spoiler" | "blockquote" | "expandable_blockquote" | "custom_emoji"
    | (string & {});
  offset: number;
  length: number;
  url?: string;
  language?: string;
  custom_emoji_id?: string;
}

export interface EmojiRef { id: string; fallback: string }

export interface ParseOptions {
  resolveEmoji?: (name: string) => EmojiRef | undefined;
  vars?: Record<string, string>;
}

export interface ParseResult {
  text: string;
  entities: RichEntity[];
  warnings: string[];
  usedEmojiNames: string[];
}

export const MAX_ENTITIES = 100;
export const MAX_MESSAGE_LENGTH = 4096;
export const MAX_CAPTION_LENGTH = 1024;

const TAG_TYPES: Record<string, RichEntity["type"]> = {
  b: "bold", strong: "bold",
  i: "italic", em: "italic",
  u: "underline", ins: "underline",
  s: "strikethrough", strike: "strikethrough", del: "strikethrough",
  code: "code", pre: "pre",
  a: "text_link",
  spoiler: "spoiler", "tg-spoiler": "spoiler",
  blockquote: "blockquote", quote: "blockquote",
  emoji: "custom_emoji", "tg-emoji": "custom_emoji",
};

const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"' };
const TOKEN =
  /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?>|\{[a-zA-Z_]+:[^{}\n]*\}|\{[a-zA-Z_]+\}|&(?:lt|gt|amp|quot|#\d+);/g;

export const isValidCustomEmojiId = (id: string) => /^\d{5,32}$/.test(id);
export const isSafeUrl = (u: string) => /^(https?:\/\/|tg:\/\/)[^\s]+$/i.test(u);

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (const m of raw.matchAll(re)) out[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}

interface Open { tag: string; type: RichEntity["type"]; start: number; attrs: Record<string, string> }

export function parseRich(input: string, opts: ParseOptions = {}): ParseResult {
  const warnings: string[] = [];
  const entities: RichEntity[] = [];
  const used: string[] = [];
  const stack: Open[] = [];
  let text = "";
  let cursor = 0;
  const vars = Object.fromEntries(Object.entries(opts.vars ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const insideCode = () => stack.some((o) => o.tag === "code" || o.tag === "pre");

  const closeAt = (idx: number) => {
    const o = stack[idx]!;
    stack.splice(idx, 1);
    let length = text.length - o.start;
    if (o.type === "custom_emoji") {
      if (length === 0) { text += "⭐"; length = 1; warnings.push("Empty <emoji> tag: used ⭐ as fallback."); }
      const id = o.attrs["id"] ?? "";
      if (!isValidCustomEmojiId(id)) { warnings.push(`Invalid custom emoji id "${id}"; fallback text only.`); return; }
      entities.push({ type: "custom_emoji", offset: o.start, length, custom_emoji_id: id });
      return;
    }
    if (length <= 0) return;
    if (o.type === "text_link") {
      const href = o.attrs["href"] ?? "";
      if (!isSafeUrl(href)) { warnings.push(`Link dropped: "${href}" is not an http(s)/tg URL.`); return; }
      entities.push({ type: "text_link", offset: o.start, length, url: href });
    } else if (o.type === "pre") {
      const language = o.attrs["lang"] ?? o.attrs["language"];
      entities.push({ type: "pre", offset: o.start, length, ...(language ? { language } : {}) });
    } else if (o.type === "blockquote" && "expandable" in o.attrs) {
      entities.push({ type: "expandable_blockquote", offset: o.start, length });
    } else {
      entities.push({ type: o.type, offset: o.start, length });
    }
  };

  for (const m of input.matchAll(TOKEN)) {
    const tok = m[0];
    text += input.slice(cursor, m.index);
    cursor = (m.index ?? 0) + tok.length;

    if (tok[0] === "&") {
      if (tok[1] === "#") text += String.fromCodePoint(Number(tok.slice(2, -1)));
      else text += NAMED[tok.slice(1, -1)] ?? tok;
      continue;
    }

    if (tok[0] === "{") {
      if (insideCode()) { text += tok; continue; }
      const body = tok.slice(1, -1);
      const colon = body.indexOf(":");
      const key = (colon === -1 ? body : body.slice(0, colon)).toLowerCase();
      const arg = colon === -1 ? "" : body.slice(colon + 1).trim();
      if (key === "emoji") {
        const ref = opts.resolveEmoji?.(arg.toLowerCase());
        if (!ref) { warnings.push(`Unknown emoji "${arg}" (not saved with /addemoji).`); text += tok; continue; }
        if (!isValidCustomEmojiId(ref.id)) { warnings.push(`Emoji "${arg}" has an invalid id; using fallback.`); text += ref.fallback; continue; }
        const offset = text.length;
        text += ref.fallback;
        entities.push({ type: "custom_emoji", offset, length: ref.fallback.length, custom_emoji_id: ref.id });
        if (!used.includes(arg.toLowerCase())) used.push(arg.toLowerCase());
      } else if (key in vars && colon === -1) {
        text += vars[key];
      } else {
        text += tok; // button tokens are handled by extractButtons; unknown stays literal
      }
      continue;
    }

    // tag
    const closing = tok[1] === "/";
    const inner = tok.slice(closing ? 2 : 1, -1).trim();
    const name = inner.split(/\s/)[0]!.toLowerCase().replace(/\/$/, "");
    const type = TAG_TYPES[name];
    if (!type) { text += tok; continue; } // not ours: keep literally
    if (insideCode() && !(closing && (name === "code" || name === "pre"))) { text += tok; continue; }

    if (!closing) {
      stack.push({ tag: name, type, start: text.length, attrs: parseAttrs(inner.slice(name.length)) });
    } else {
      let idx = -1;
      for (let i = stack.length - 1; i >= 0; i--) if (TAG_TYPES[stack[i]!.tag] === type) { idx = i; break; }
      if (idx === -1) { warnings.push(`Closing </${name}> without an opening tag was ignored.`); continue; }
      for (let i = stack.length - 1; i > idx; i--) {
        warnings.push(`<${stack[i]!.tag}> was not closed before </${name}>; closed automatically.`);
        closeAt(i);
      }
      closeAt(idx);
    }
  }
  text += input.slice(cursor);
  for (let i = stack.length - 1; i >= 0; i--) {
    warnings.push(`<${stack[i]!.tag}> was never closed; closed at end of message.`);
    closeAt(i);
  }

  entities.sort((a, b) => a.offset - b.offset || b.length - a.length);
  if (entities.length > MAX_ENTITIES) {
    warnings.push(`Too many formatting entities (${entities.length}); Telegram allows ${MAX_ENTITIES}. Extra ones were dropped.`);
    entities.length = MAX_ENTITIES;
  }
  return { text, entities, warnings, usedEmojiNames: used };
}

// ───────────── entities → markup (so native Telegram formatting can round-trip) ─────────────

export const escapeMarkup = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const TYPE_TO_TAG: Partial<Record<string, string>> = {
  bold: "b", italic: "i", underline: "u", strikethrough: "s", code: "code", pre: "pre",
  spoiler: "spoiler", blockquote: "blockquote", expandable_blockquote: "blockquote",
};

/** Splits partially overlapping entities so every entity is properly nested. */
function normalizeNesting(list: RichEntity[]): RichEntity[] {
  const queue = [...list].sort((a, b) => a.offset - b.offset || b.length - a.length);
  const out: RichEntity[] = [];
  const stack: RichEntity[] = [];
  while (queue.length) {
    const e = queue.shift()!;
    while (stack.length && stack[stack.length - 1]!.offset + stack[stack.length - 1]!.length <= e.offset) stack.pop();
    const top = stack[stack.length - 1];
    const topEnd = top ? top.offset + top.length : Infinity;
    if (top && e.offset + e.length > topEnd) {
      const head = { ...e, length: topEnd - e.offset };
      const tail = { ...e, offset: topEnd, length: e.offset + e.length - topEnd };
      out.push(head); stack.push(head);
      queue.push(tail);
      queue.sort((a, b) => a.offset - b.offset || b.length - a.length);
    } else {
      out.push(e); stack.push(e);
    }
  }
  return out;
}

export function entitiesToMarkup(text: string, entities: RichEntity[] = []): string {
  const usable = normalizeNesting(
    entities.filter((e) => e.type === "custom_emoji" || e.type === "text_link" || TYPE_TO_TAG[e.type]),
  );
  const open = new Map<number, string[]>();
  const close = new Map<number, string[]>();
  usable.forEach((e) => {
    let o: string, c: string;
    if (e.type === "custom_emoji") { o = `<emoji id="${e.custom_emoji_id}">`; c = "</emoji>"; }
    else if (e.type === "text_link") { o = `<a href="${(e.url ?? "").replace(/"/g, "&quot;")}">`; c = "</a>"; }
    else {
      const tag = TYPE_TO_TAG[e.type]!;
      const extra = e.type === "expandable_blockquote" ? " expandable" : e.type === "pre" && e.language ? ` lang="${e.language}"` : "";
      o = `<${tag}${extra}>`; c = `</${tag}>`;
    }
    (open.get(e.offset) ?? open.set(e.offset, []).get(e.offset)!).push(o);
    const end = e.offset + e.length;
    (close.get(end) ?? close.set(end, []).get(end)!).unshift(c); // innermost (latest opened) closes first
  });
  let out = "";
  for (let i = 0; i <= text.length; i++) {
    for (const c of close.get(i) ?? []) out += c;
    for (const o of open.get(i) ?? []) out += o;
    if (i < text.length) out += escapeMarkup(text[i]!);
  }
  return out;
}

// ───────────── inline buttons ─────────────

export interface ButtonSpec { text: string; url: string; iconEmojiName?: string }

/** Pulls {btn:Label|url|emojiName} tokens out of markup. Tokens on the same line share a row. */
export function extractButtons(markup: string): { markup: string; rows: ButtonSpec[][]; warnings: string[] } {
  const rows: ButtonSpec[][] = [];
  const warnings: string[] = [];
  let lastEnd = -1;
  const re = /\{btn:([^{}\n]*)\}|\{row\}/gi;
  for (const m of markup.matchAll(re)) {
    const idx = m.index ?? 0;
    if (m[0].toLowerCase() === "{row}") { rows.push([]); lastEnd = idx + m[0].length; continue; }
    const [label, url, icon] = (m[1] ?? "").split("|").map((s) => s.trim());
    if (!label || !url || !isSafeUrl(url)) { warnings.push(`Button "${m[1]}" ignored (needs Label|https://url).`); continue; }
    const newRow = rows.length === 0 || (lastEnd !== -1 && markup.slice(lastEnd, idx).includes("\n"));
    if (newRow) rows.push([]);
    rows[rows.length - 1]!.push({ text: label.slice(0, 64), url, ...(icon ? { iconEmojiName: icon.toLowerCase() } : {}) });
    lastEnd = idx + m[0].length;
  }
  const cleaned = markup.replace(re, "").replace(/[ \t]+\n/g, "\n").replace(/\s+$/g, "");
  return { markup: cleaned, rows: rows.filter((r) => r.length), warnings };
}
