import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRich, entitiesToMarkup, extractButtons } from "../src/richtext";

const emoji = (n: string) => (n === "crown" ? { id: "5368324170671202286", fallback: "👑" } : n === "skull" ? { id: "5368324170671202999", fallback: "💀" } : undefined);

test("replaces {emoji:name} with a custom_emoji entity at the right UTF-16 offset", () => {
  const r = parseRich("Welcome {emoji:crown} to THE HELLBORN EMPIRE", { resolveEmoji: emoji });
  assert.equal(r.text, "Welcome 👑 to THE HELLBORN EMPIRE");
  assert.deepEqual(r.entities, [{ type: "custom_emoji", offset: 8, length: 2, custom_emoji_id: "5368324170671202286" }]);
  assert.deepEqual(r.usedEmojiNames, ["crown"]);
});

test("supports several custom emoji in one message", () => {
  const r = parseRich("{emoji:crown}{emoji:skull} x {emoji:crown}", { resolveEmoji: emoji });
  assert.equal(r.entities.length, 3);
  assert.deepEqual(r.entities.map((e) => e.offset), [0, 2, 7]);
});

test("offsets count UTF-16 units, so astral characters before an emoji shift correctly", () => {
  const r = parseRich("𝙃𝙀𝙇𝙇 {emoji:crown}", { resolveEmoji: emoji });
  // each math-bold letter is 2 UTF-16 units → 4 letters = 8, + space = 9
  assert.equal(r.entities[0]!.offset, 9);
  assert.equal(r.text.slice(9, 11), "👑");
});

test("unknown emoji stays literal and warns", () => {
  const r = parseRich("hi {emoji:nope}", { resolveEmoji: emoji });
  assert.equal(r.text, "hi {emoji:nope}");
  assert.equal(r.entities.length, 0);
  assert.match(r.warnings[0]!, /Unknown emoji/);
});

test("rejects non-numeric custom emoji ids (e.g. a pack URL) and keeps fallback", () => {
  const r = parseRich('<emoji id="https://t.me/addemoji/Pack">🔥</emoji>');
  assert.equal(r.text, "🔥");
  assert.equal(r.entities.length, 0);
  assert.match(r.warnings[0]!, /Invalid custom emoji id/);
});

test("nested formatting, links, code, spoiler", () => {
  const r = parseRich('<b>bold <i>both</i></b> <u>u</u> <s>s</s> <a href="https://t.me/x">link</a> <code>c</code> <spoiler>sp</spoiler>');
  assert.equal(r.text, "bold both u s link c sp");
  const types = r.entities.map((e) => e.type);
  assert.deepEqual(types, ["bold", "italic", "underline", "strikethrough", "text_link", "code", "spoiler"]);
  assert.equal(r.entities[0]!.length, 9);
  assert.equal(r.entities[4]!.url, "https://t.me/x");
});

test("unsafe link schemes are dropped", () => {
  const r = parseRich('<a href="javascript:alert(1)">x</a>');
  assert.equal(r.text, "x");
  assert.equal(r.entities.length, 0);
  assert.match(r.warnings[0]!, /Link dropped/);
});

test("variables are inserted as plain text and cannot inject markup", () => {
  const r = parseRich("Hi {name}!", { vars: { name: "<b>evil</b>" } });
  assert.equal(r.text, "Hi <b>evil</b>!");
  assert.equal(r.entities.length, 0);
});

test("misnested and unclosed tags are repaired with warnings", () => {
  const r = parseRich("<b>a <i>b</b> c");
  assert.equal(r.text, "a b c");
  assert.ok(r.warnings.length >= 1);
  assert.ok(r.entities.some((e) => e.type === "bold"));
});

test("tags inside <code> are literal", () => {
  const r = parseRich("<code><b>x</b> {emoji:crown}</code>", { resolveEmoji: emoji });
  assert.equal(r.text, "<b>x</b> {emoji:crown}");
  assert.deepEqual(r.entities.map((e) => e.type), ["code"]);
});

test("html entities decode", () => {
  assert.equal(parseRich("a &lt;b&gt; &amp; &quot;q&quot; &#128081;").text, 'a <b> & "q" 👑');
});

test("entitiesToMarkup round-trips native Telegram entities (incl. premium emoji)", () => {
  const text = "Hi 👑 bold link";
  const entities = [
    { type: "custom_emoji", offset: 3, length: 2, custom_emoji_id: "5368324170671202286" },
    { type: "bold", offset: 6, length: 4 },
    { type: "text_link", offset: 11, length: 4, url: "https://example.com" },
  ];
  const markup = entitiesToMarkup(text, entities);
  const back = parseRich(markup);
  assert.equal(back.text, text);
  assert.deepEqual(back.entities, entities);
});

test("overlapping native entities are split so markup stays valid", () => {
  const markup = entitiesToMarkup("abcdef", [
    { type: "bold", offset: 0, length: 4 },
    { type: "italic", offset: 2, length: 4 },
  ]);
  const back = parseRich(markup);
  assert.equal(back.text, "abcdef");
  assert.deepEqual(back.warnings, []);
});

test("literal < and & in native text are escaped on the way back", () => {
  const markup = entitiesToMarkup("1 < 2 & 3", []);
  assert.equal(parseRich(markup).text, "1 < 2 & 3");
});

test("extractButtons groups same-line buttons and splits lines", () => {
  const src = "Hello\n{btn:Site|https://a.com} {btn:Chat|https://t.me/x|crown}\n{btn:Docs|https://d.com}";
  const r = extractButtons(src);
  assert.equal(r.markup, "Hello");
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0]!.length, 2);
  assert.equal(r.rows[0]![1]!.iconEmojiName, "crown");
  assert.equal(r.rows[1]![0]!.text, "Docs");
});

test("extractButtons rejects bad urls", () => {
  const r = extractButtons("{btn:Bad|ftp://x}");
  assert.equal(r.rows.length, 0);
  assert.equal(r.warnings.length, 1);
});
