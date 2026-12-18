import { BRAND, BRAND_PLAIN, THEMES } from "./constants";

/**
 * Registry of every customisable bot/website setting. Stored in BotSettings (key → JSON) so that
 * the bot, the website and the dashboard all read the same source of truth.
 */
export type SettingType = "string" | "text" | "boolean" | "number" | "theme" | "color" | "media" | "list";

export interface SettingDef {
  key: string;
  type: SettingType;
  default: string | boolean | number;
  label: string;
  help: string;
  /** Needs a reply to a photo/animation/video instead of a typed value. */
  media?: boolean;
  max?: number;
}

export const SETTING_DEFS: SettingDef[] = [
  { key: "brand.name", type: "string", default: BRAND_PLAIN, label: "Brand name", help: "Plain-text name used in headers and on the website.", max: 64 },
  { key: "brand.title", type: "string", default: BRAND, label: "Decorative title", help: "Fancy title line shown in the start card.", max: 120 },
  { key: "welcome.text", type: "text", default:
      "Welcome, {name}.\n\nYou have entered <b>THE HELLBORN EMPIRE</b> — a private vault of releases.\nInvite real people, earn rank, unlock the sealed files.",
    label: "Welcome text", help: "Rich markup. Variables: {name} {first_name} {username} {referral_link} {brand}", max: 1500 },
  { key: "welcome.media", type: "media", default: "", label: "Welcome picture/animation", help: "Reply to a photo, GIF or video with /setwelcomepic.", media: true },
  { key: "menu.title", type: "text", default: "<b>THE EMPIRE · MAIN MENU</b>\nChoose your path.", label: "Menu text", help: "Rich markup shown above the main menu buttons.", max: 800 },
  { key: "menu.media", type: "media", default: "", label: "Menu picture", help: "Reply to a photo with /setmenupic.", media: true },
  { key: "footer", type: "text", default: "𓆤 LEGACY OVER ATTENTION", label: "Footer", help: "Appended to the bottom of major cards.", max: 200 },
  { key: "theme", type: "theme", default: "crimson", label: "Theme", help: `One of: ${Object.keys(THEMES).join(", ")}` },
  { key: "theme.accent", type: "color", default: "", label: "Accent override", help: "Optional #RRGGBB that overrides the theme accent on the website." },
  { key: "web.banner", type: "media", default: "", label: "Website banner image", help: "Reply to a photo with /setbanner.", media: true },
  { key: "web.tagline", type: "string", default: "The devil's file network.", label: "Website tagline", help: "Shown in the landing hero.", max: 140 },
  { key: "bot.description", type: "text", default: "Private release vault. Invite friends, unlock files, win giveaways.", label: "Bot description", help: "Pushed to Telegram with setMyDescription (≤ 512 chars).", max: 512 },
  { key: "bot.short_description", type: "string", default: "Private release vault of THE HELLBORN EMPIRE.", label: "Bot short description", help: "Pushed to Telegram with setMyShortDescription (≤ 120 chars).", max: 120 },
  { key: "intro.animation", type: "boolean", default: true, label: "Animated intro", help: "Play the frame-by-frame intro on /start." },
  { key: "intro.frames", type: "list", default: "𓆤 AWAKENING THE EMPIRE...|🕷 WEAVING THE WEB...|𓃵 OPENING THE GATES...", label: "Intro frames", help: "Frames separated by | (max 6).", max: 400 },
  { key: "intro.delay_ms", type: "number", default: 650, label: "Intro frame delay (ms)", help: "300–1500." },
  { key: "button.files", type: "string", default: "📂 Files", label: "Button: Files", help: "", max: 24 },
  { key: "button.account", type: "string", default: "👤 Account", label: "Button: Account", help: "", max: 24 },
  { key: "button.referrals", type: "string", default: "🕷 Referrals", label: "Button: Referrals", help: "", max: 24 },
  { key: "button.requests", type: "string", default: "📨 Requests", label: "Button: Requests", help: "", max: 24 },
  { key: "button.giveaways", type: "string", default: "🎁 Giveaways", label: "Button: Giveaways", help: "", max: 24 },
  { key: "button.help", type: "string", default: "❓ Help", label: "Button: Help", help: "", max: 24 },
  { key: "button.webapp", type: "string", default: "🌐 Open Empire", label: "Button: Web app", help: "", max: 24 },
  { key: "files.protect_content", type: "boolean", default: false, label: "Protect delivered files", help: "Disable forwarding/saving of delivered files (protect_content)." },
  { key: "referral.velocity_per_hour", type: "number", default: 25, label: "Referral velocity limit", help: "Max new referrals one person can receive per hour before extras are rejected." },
  { key: "referral.require_gates", type: "boolean", default: true, label: "Referral needs join gates", help: "A referral only becomes VALID after the new user passes every global join gate." },
  { key: "requests.broadcast_limit", type: "number", default: 500, label: "Request broadcast size", help: "Max users who receive a new request broadcast." },
];

export const SETTING_BY_KEY: Record<string, SettingDef> = Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d]));
export const SETTING_DEFAULTS: Record<string, string | boolean | number> = Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d.default]));

export type CoerceResult = { ok: true; value: string | boolean | number } | { ok: false; error: string };

export function coerceSetting(key: string, raw: string): CoerceResult {
  const def = SETTING_BY_KEY[key];
  if (!def) return { ok: false, error: `Unknown setting "${key}".` };
  const v = raw.trim();
  switch (def.type) {
    case "boolean":
      if (/^(on|true|yes|1|enable[d]?)$/i.test(v)) return { ok: true, value: true };
      if (/^(off|false|no|0|disable[d]?)$/i.test(v)) return { ok: true, value: false };
      return { ok: false, error: "Use on or off." };
    case "number": {
      const n = Number(v);
      if (!Number.isFinite(n)) return { ok: false, error: "Must be a number." };
      if (key === "intro.delay_ms" && (n < 300 || n > 1500)) return { ok: false, error: "Delay must be 300–1500 ms." };
      if (n < 0) return { ok: false, error: "Must be ≥ 0." };
      return { ok: true, value: Math.floor(n) };
    }
    case "theme":
      return (v.toLowerCase() in THEMES) ? { ok: true, value: v.toLowerCase() } : { ok: false, error: `Themes: ${Object.keys(THEMES).join(", ")}` };
    case "color":
      return v === "" || /^#[0-9a-f]{6}$/i.test(v) ? { ok: true, value: v.toLowerCase() } : { ok: false, error: "Use #RRGGBB, e.g. #b3122f" };
    case "list": {
      const frames = v.split("|").map((s) => s.trim()).filter(Boolean);
      if (!frames.length || frames.length > 6) return { ok: false, error: "Give 1–6 frames separated by |" };
      return { ok: true, value: frames.join("|") };
    }
    case "media":
      return { ok: false, error: "Reply to a photo / animation / video with the matching command." };
    default:
      if (!v) return { ok: false, error: "Value cannot be empty." };
      if (def.max && v.length > def.max) return { ok: false, error: `Too long (max ${def.max}).` };
      return { ok: true, value: v };
  }
}

export interface StoredMedia { type: "photo" | "animation" | "video"; fileId: string }
