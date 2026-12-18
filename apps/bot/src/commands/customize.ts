import type { Bot } from "grammy";
import { SETTING_BY_KEY, SETTING_DEFS, THEMES, coerceSetting } from "@hellborn/shared";
import { escapeMarkup } from "@hellborn/shared";
import { cmd, cb } from "../lib/commands";
import { argMarkup, btn, compose, messageMarkup, say, screen, sendComposed } from "../lib/ui";
import { allSettings, resetSettings, setSetting, getSetting } from "../services/settings";
import { audit } from "../services/audit";
import { log } from "../config";
import { extractMedia } from "../services/files";
import { mediaOf } from "./emoji";
import type { BotContext } from "../lib/types";

const botfatherNote = "ℹ️ <b>BotFather-only:</b> the bot's @username, its profile photo, the inline placeholder, and the Menu Button/Mini App URL (/setmenubutton, /newapp) are set only in @BotFather. Everything else here is stored in the database and applies instantly.";

async function setAndLog(ctx: BotContext, key: string, value: string | boolean | number | { type: string; fileId: string }) {
  await setSetting(key, value as never, String(ctx.from!.id));
  await audit({ actor: String(ctx.from!.id), action: "SETTING_CHANGED", entityType: "BotSettings", entityId: key });
}

/** Push name/description to Telegram itself (these ARE available through the Bot API). */
async function pushIdentity(ctx: BotContext, what: "name" | "description" | "short") {
  try {
    if (what === "name") await ctx.api.setMyName(String(await getSetting("brand.name")).slice(0, 64));
    if (what === "description") await ctx.api.setMyDescription(String(await getSetting("bot.description")).slice(0, 512));
    if (what === "short") await ctx.api.setMyShortDescription(String(await getSetting("bot.short_description")).slice(0, 120));
    return "";
  } catch (err) {
    log.warn("push identity failed", { what, err });
    return "\n⚠️ Saved, but Telegram refused the update (name changes are rate limited). Try again later.";
  }
}

function textSetter(names: string | string[], key: string, label: string, opts: { rich?: boolean; after?: (ctx: BotContext) => Promise<string> } = {}) {
  return (bot: Bot<BotContext>) => cmd(bot, names, { perm: "SETTINGS", privateOnly: true }, async (ctx, args, reply) => {
    const raw = opts.rich ? (argMarkup(ctx) || (reply ? messageMarkup(reply) : "")) : args;
    const def = SETTING_BY_KEY[key]!;
    if (!raw) return say(ctx, `<b>${label}</b>\nCurrent: <code>${escapeMarkup(String(await getSetting(key)).slice(0, 300))}</code>\n\nUsage: /${Array.isArray(names) ? names[0] : names} &lt;new value&gt;${opts.rich ? "\nRich markup, {emoji:name}, {btn:Label|url} and native Telegram formatting are supported. Reply to a message to use its content." : ""}`);
    const r = coerceSetting(key, raw);
    if (!r.ok) return say(ctx, `❌ ${escapeMarkup(r.error)}`);
    if (opts.rich) { const c = await compose(raw, { name: "Preview", first_name: "Preview", username: "@preview", referral_link: "https://t.me/…", brand: "" }); if (def.max && raw.length > def.max) return say(ctx, `Too long (max ${def.max}).`); await sendComposed(ctx.api, ctx.chat!.id, c); if (c.warnings.length) await say(ctx, `⚠️ ${c.warnings.map(escapeMarkup).join("\n⚠️ ")}`); }
    await setAndLog(ctx, key, r.value);
    return say(ctx, `✅ ${label} updated.${opts.after ? await opts.after(ctx) : ""}`);
  });
}

function mediaSetter(name: string, key: string, label: string) {
  return (bot: Bot<BotContext>) => cmd(bot, name, { perm: "SETTINGS", privateOnly: true, caption: true }, async (ctx, args, media) => {
    if (args.toLowerCase() === "off") { await resetSettings(key); return say(ctx, `✅ ${label} removed.`); }
    const m = mediaOf(media);
    if (!m && !extractMedia(media)) return say(ctx, `Reply to a <b>photo, GIF or video</b> with /${name} (or send it with the command as caption). <code>/${name} off</code> removes it.`);
    if (!m) return say(ctx, "Only photos, GIFs (animations) and videos are supported.");
    await setAndLog(ctx, key, m);
    return say(ctx, `✅ ${label} updated.`);
  });
}

export function register(bot: Bot<BotContext>) {
  textSetter("setname", "brand.name", "Brand name", { after: async (c) => (await pushIdentity(c, "name")) + "\nTelegram bot display name updated too." })(bot);
  textSetter("setdescription", "bot.description", "Bot description", { after: async (c) => { const a = await pushIdentity(c, "description"); return a || "\nPushed to Telegram (profile “What can this bot do?”)."; } })(bot);
  textSetter("setwelcome", "welcome.text", "Welcome text", { rich: true })(bot);
  textSetter("setmenu", "menu.title", "Menu text", { rich: true })(bot);
  textSetter("setfooter", "footer", "Footer", { rich: true })(bot);
  mediaSetter("setmenupic", "menu.media", "Menu picture")(bot);
  mediaSetter("setwelcomepic", "welcome.media", "Welcome picture/animation")(bot);
  mediaSetter("setbanner", "web.banner", "Website banner")(bot);

  cmd(bot, "settheme", { perm: "SETTINGS", privateOnly: true }, async (ctx, args) => {
    const [name = "", accent] = args.split(/\s+/);
    const t = coerceSetting("theme", name);
    if (!t.ok) return say(ctx, `🎨 Usage: /settheme &lt;${Object.keys(THEMES).join("|")}&gt; [#accent]\nCurrent: <b>${await getSetting("theme")}</b>`);
    await setAndLog(ctx, "theme", t.value);
    if (accent) { const a = coerceSetting("theme.accent", accent); if (!a.ok) return say(ctx, `Theme saved, but: ${escapeMarkup(a.error)}`); await setAndLog(ctx, "theme.accent", a.value); }
    return say(ctx, `✅ Theme: <b>${t.value}</b>${accent ? ` · accent ${accent}` : ""}. The website picks it up immediately.`);
  });

  cmd(bot, "setbutton", { perm: "SETTINGS", privateOnly: true }, async (ctx, args) => {
    const m = /^(files|account|referrals|requests|giveaways|help|webapp)\s+([\s\S]{1,24})$/i.exec(args);
    if (!m) return say(ctx, "Usage: /setbutton &lt;files|account|referrals|requests|giveaways|help|webapp&gt; &lt;label (≤24 chars)&gt;\nExample: <code>/setbutton files 📂 The Vault</code>");
    await setAndLog(ctx, `button.${m[1]!.toLowerCase()}`, m[2]!.trim());
    return say(ctx, "✅ Button label updated. /menu to see it.");
  });

  cmd(bot, "resetsettings", { perm: "SETTINGS", privateOnly: true }, async (ctx, args) => {
    if (!args) return say(ctx, "♻️ Usage: /resetsettings &lt;key | prefix. | all&gt;\nExamples: <code>/resetsettings button.</code> · <code>/resetsettings welcome.text</code> · <code>/resetsettings all</code>", [[btn.cb("List keys", "cfg:keys")]]);
    if (args === "all") return say(ctx, "⚠️ Reset <b>every</b> customization to defaults?", [[btn.cb("✅ Yes, reset all", "cfg:reset:all"), btn.cb("❌ Cancel", "cfg:cancel")]]);
    if (!SETTING_DEFS.some((d) => d.key === args || (args.endsWith(".") && d.key.startsWith(args)))) return say(ctx, "Unknown key. See /setbot for the list.");
    const n = await resetSettings(args);
    await audit({ actor: String(ctx.from!.id), action: "SETTINGS_RESET", metadata: { target: args } });
    return say(ctx, `✅ Reset (${n} stored value${n === 1 ? "" : "s"} cleared).`);
  });

  cmd(bot, "setbot", { perm: "SETTINGS", privateOnly: true }, async (ctx, args) => {
    const m = /^(\S+)\s+([\s\S]+)$/.exec(args);
    if (m) { // generic: /setbot <key> <value>
      const key = m[1]!;
      const r = coerceSetting(key, m[2]!);
      if (!r.ok) return say(ctx, `❌ ${escapeMarkup(r.error)}`);
      await setAndLog(ctx, key, r.value);
      if (key === "brand.name") await pushIdentity(ctx, "name");
      if (key === "bot.description") await pushIdentity(ctx, "description");
      if (key === "bot.short_description") await pushIdentity(ctx, "short");
      return say(ctx, `✅ <code>${escapeMarkup(key)}</code> updated.`);
    }
    return showPanel(ctx);
  });

  cb(bot, /^cfg:keys$/, "SETTINGS", async (ctx) => { await ctx.answerCallbackQuery(); return showKeys(ctx); });
  cb(bot, /^cfg:cancel$/, "SETTINGS", async (ctx) => { await ctx.answerCallbackQuery(); return screen(ctx, "Cancelled."); });
  cb(bot, /^cfg:reset:all$/, "SETTINGS", async (ctx) => {
    const n = await resetSettings();
    await audit({ actor: String(ctx.from!.id), action: "SETTINGS_RESET", metadata: { target: "all" } });
    await ctx.answerCallbackQuery({ text: "Reset." });
    return screen(ctx, `♻️ All customization reset (${n} values cleared).`);
  });
  cb(bot, /^cfg:(panel|keys)$/, "SETTINGS", async (ctx, m) => { await ctx.answerCallbackQuery(); return m[1] === "keys" ? showKeys(ctx) : showPanel(ctx); });
}

async function showPanel(ctx: BotContext) {
  const s = await allSettings();
  const show = (k: string) => escapeMarkup(String(typeof s[k] === "object" ? "set ✓" : s[k]).slice(0, 40) || "—");
  const lines = [
    "⚙️ <b>HELLBORN CUSTOMIZATION</b>", "",
    `Name: <b>${show("brand.name")}</b> → /setname`, `Theme: <b>${show("theme")}</b> → /settheme`,
    `Welcome picture: ${show("welcome.media")} → /setwelcomepic`, `Menu picture: ${show("menu.media")} → /setmenupic`,
    `Website banner: ${show("web.banner")} → /setbanner`, `Intro animation: <b>${show("intro.animation")}</b>`, "",
    "<b>Text</b>: /setwelcome · /setmenu · /setfooter · /setdescription", "<b>Buttons</b>: /setbutton &lt;name&gt; &lt;label&gt;",
    "<b>Anything else</b>: <code>/setbot &lt;key&gt; &lt;value&gt;</code> (list below)", "<b>Reset</b>: /resetsettings", "", botfatherNote,
  ];
  return screen(ctx, lines.join("\n"), [[btn.cb("🔑 All setting keys", "cfg:keys")]]);
}

async function showKeys(ctx: BotContext) {
  const s = await allSettings();
  const body = SETTING_DEFS.filter((d) => d.type !== "media").map((d) => `<code>${d.key}</code> = ${escapeMarkup(String(s[d.key]).replace(/\n/g, " ").slice(0, 36))}`).join("\n");
  return screen(ctx, `🔑 <b>SETTING KEYS</b>\n\n${body}\n\n<code>/setbot intro.animation off</code>`, [[btn.cb("⬅️ Panel", "cfg:panel")]]);
}
