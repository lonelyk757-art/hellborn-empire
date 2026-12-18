import { DEFAULT_OWNER_ID } from "./constants";

export interface BotEnv {
  BOT_TOKEN: string; DATABASE_URL: string; OWNER_ID: string;
  WEB_APP_URL?: string; STORAGE_CHANNEL_ID?: string;
  WEBHOOK_URL?: string; WEBHOOK_SECRET?: string; BOT_PORT: number; OUTBOX_RATE_PER_SEC: number;
}
export interface WebEnv {
  BOT_TOKEN: string; DATABASE_URL: string; OWNER_ID: string; SESSION_SECRET: string;
  NEXT_PUBLIC_APP_URL: string; NEXT_PUBLIC_BOT_USERNAME: string;
}

type Source = Record<string, string | undefined>;

function collect(source: Source, rules: Array<[string, (v: string) => string | null, boolean?]>) {
  const errors: string[] = [];
  for (const [key, check, optional] of rules) {
    const v = source[key]?.trim();
    if (!v) { if (!optional) errors.push(`${key} is required`); continue; }
    const problem = check(v);
    if (problem) errors.push(`${key}: ${problem}`);
  }
  if (errors.length) throw new Error(`Invalid environment configuration:\n - ${errors.join("\n - ")}`);
}

const token = (v: string) => (/^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(v) ? null : "does not look like a BotFather token (123456:ABC…)");
const dbUrl = (v: string) => (/^postgres(ql)?:\/\//.test(v) ? null : "must start with postgresql://");
const digits = (v: string) => (/^\d{5,}$/.test(v) ? null : "must be a numeric Telegram user id");
const url = (v: string) => { try { new URL(v); return null; } catch { return "must be a valid URL"; } };
const chatId = (v: string) => (/^-?\d{5,}$/.test(v) ? null : "must be a numeric chat id like -1001234567890");

export function loadBotEnv(source: Source = process.env): BotEnv {
  const withDefaults: Source = { ...source, OWNER_ID: source["OWNER_ID"]?.trim() || DEFAULT_OWNER_ID };
  collect(withDefaults, [
    ["BOT_TOKEN", token], ["DATABASE_URL", dbUrl], ["OWNER_ID", digits],
    ["WEB_APP_URL", url, true], ["STORAGE_CHANNEL_ID", chatId, true],
    ["WEBHOOK_URL", (v) => (v.startsWith("https://") ? null : "must be https"), true],
  ]);
  if (withDefaults["WEBHOOK_URL"] && !withDefaults["WEBHOOK_SECRET"]) throw new Error("WEBHOOK_SECRET is required when WEBHOOK_URL is set");
  const rate = Number(withDefaults["OUTBOX_RATE_PER_SEC"] ?? 20);
  return {
    BOT_TOKEN: withDefaults["BOT_TOKEN"]!.trim(), DATABASE_URL: withDefaults["DATABASE_URL"]!.trim(), OWNER_ID: withDefaults["OWNER_ID"]!,
    WEB_APP_URL: withDefaults["WEB_APP_URL"]?.trim() || undefined,
    STORAGE_CHANNEL_ID: withDefaults["STORAGE_CHANNEL_ID"]?.trim() || undefined,
    WEBHOOK_URL: withDefaults["WEBHOOK_URL"]?.trim() || undefined,
    WEBHOOK_SECRET: withDefaults["WEBHOOK_SECRET"]?.trim() || undefined,
    BOT_PORT: Number(withDefaults["BOT_PORT"] ?? 8080) || 8080,
    OUTBOX_RATE_PER_SEC: Math.min(28, Math.max(1, Number.isFinite(rate) ? rate : 20)),
  };
}

export function loadWebEnv(source: Source = process.env): WebEnv {
  const withDefaults: Source = { ...source, OWNER_ID: source["OWNER_ID"]?.trim() || DEFAULT_OWNER_ID };
  collect(withDefaults, [
    ["BOT_TOKEN", token], ["DATABASE_URL", dbUrl], ["OWNER_ID", digits],
    ["SESSION_SECRET", (v) => (v.length >= 32 ? null : "must be at least 32 characters")],
    ["NEXT_PUBLIC_APP_URL", url],
    ["NEXT_PUBLIC_BOT_USERNAME", (v) => (/^[A-Za-z0-9_]{4,32}$/.test(v) ? null : "bot username without @")],
  ]);
  return {
    BOT_TOKEN: withDefaults["BOT_TOKEN"]!, DATABASE_URL: withDefaults["DATABASE_URL"]!, OWNER_ID: withDefaults["OWNER_ID"]!,
    SESSION_SECRET: withDefaults["SESSION_SECRET"]!, NEXT_PUBLIC_APP_URL: withDefaults["NEXT_PUBLIC_APP_URL"]!,
    NEXT_PUBLIC_BOT_USERNAME: withDefaults["NEXT_PUBLIC_BOT_USERNAME"]!,
  };
}
