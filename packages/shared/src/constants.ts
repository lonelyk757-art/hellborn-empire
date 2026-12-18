export const BRAND = "𓆤⋆ ˚｡ 𓊈𝙏𝙃𝙀 𝙃𝙀𝙇𝙇𝘽𝙊𝙍𝙉 𝙀𝙈𝙋𝙄𝙍𝙀ᬼ⃟𓃵𓊉 ⋆ ˚｡𓆤⋆";
export const BRAND_PLAIN = "THE HELLBORN EMPIRE";
export const DEFAULT_OWNER_ID = "8828512395";

/** Admin permission keys. The owner implicitly holds all of them. */
export const PERMISSIONS = [
  "FILES", "USERS", "BROADCAST", "GIVEAWAYS", "GATES",
  "GROUPS", "EMOJIS", "SETTINGS", "REQUESTS", "STATS", "REFERRALS",
] as const;
export type Permission = (typeof PERMISSIONS)[number];
export const DEFAULT_ADMIN_PERMISSIONS: Permission[] = ["FILES", "REQUESTS", "GIVEAWAYS", "STATS"];

export const isPermission = (v: string): v is Permission => (PERMISSIONS as readonly string[]).includes(v);

/** Parses "files,users" / "all" into a validated permission list. */
export function parsePermissions(input: string): { perms: Permission[]; invalid: string[] } {
  const parts = input.split(/[\s,]+/).map((p) => p.trim().toUpperCase()).filter(Boolean);
  if (parts.includes("ALL")) return { perms: [...PERMISSIONS], invalid: [] };
  const perms: Permission[] = [];
  const invalid: string[] = [];
  for (const p of parts) {
    if (!isPermission(p)) invalid.push(p);
    else if (!perms.includes(p)) perms.push(p);
  }
  return { perms, invalid };
}

export const THEMES = {
  crimson: { accent: "#b3122f", glow: "#e0314f", bg: "#070506" },
  dark: { accent: "#8a8a93", glow: "#c9c9d1", bg: "#050505" },
  ember: { accent: "#d9531e", glow: "#ff8a4c", bg: "#080504" },
  midnight: { accent: "#3a4fd6", glow: "#7b8cff", bg: "#04050a" },
  purple: { accent: "#7a1fa2", glow: "#b44fe0", bg: "#07040a" },
} as const;
export type ThemeName = keyof typeof THEMES;

export const FILE_CATEGORIES_HINT = ["General", "Software", "Archives", "Media", "Documents", "Bots", "Other"];
