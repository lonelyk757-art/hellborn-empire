import { prisma } from "@hellborn/database";
import { SETTING_BY_KEY, SETTING_DEFAULTS, type StoredMedia } from "@hellborn/shared";

type Val = string | boolean | number | StoredMedia;
const TTL = 15_000;
let cache = new Map<string, Val>();
let loadedAt = 0;

async function load() {
  if (Date.now() - loadedAt < TTL) return;
  const rows = await prisma.botSettings.findMany();
  cache = new Map(rows.map((r) => [r.key, r.value as Val]));
  loadedAt = Date.now();
}

export const invalidateSettings = () => { loadedAt = 0; };

export async function getSetting<T extends string | boolean | number = string>(key: string): Promise<T> {
  await load();
  const v = cache.get(key);
  return (v !== undefined && typeof v !== "object" ? v : SETTING_DEFAULTS[key]) as T;
}

export async function getMedia(key: string): Promise<StoredMedia | null> {
  await load();
  const v = cache.get(key);
  return v && typeof v === "object" && "fileId" in v ? v : null;
}

export async function setSetting(key: string, value: Val, by?: string) {
  if (!SETTING_BY_KEY[key]) throw new Error(`Unknown setting ${key}`);
  await prisma.botSettings.upsert({
    where: { key },
    update: { value: value as never, updatedBy: by },
    create: { key, value: value as never, updatedBy: by },
  });
  invalidateSettings();
}

/** Reset one key, a prefix ("button."), or everything (undefined). Returns number of rows reset. */
export async function resetSettings(target?: string): Promise<number> {
  const where = !target ? {} : target.endsWith(".") ? { key: { startsWith: target } } : { key: target };
  const r = await prisma.botSettings.deleteMany({ where });
  invalidateSettings();
  return r.count;
}

export async function allSettings(): Promise<Record<string, Val>> {
  await load();
  return { ...SETTING_DEFAULTS, ...Object.fromEntries(cache) } as Record<string, Val>;
}
