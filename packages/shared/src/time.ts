const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** "90m", "2h30m", "1d", "45s" → milliseconds (null if invalid). Bare numbers are hours. */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * UNIT_MS.h!);
  const re = /(\d+(?:\.\d+)?)([smhdw])/g;
  let total = 0, consumed = 0;
  for (const m of s.matchAll(re)) { total += Number(m[1]) * UNIT_MS[m[2]!]!; consumed += m[0].length; }
  return consumed === s.length && total > 0 ? Math.round(total) : null;
}

export function formatDuration(ms: number): string {
  if (ms <= 0) return "0s";
  const parts: string[] = [];
  let r = Math.floor(ms / 1000);
  for (const [label, size] of [["d", 86400], ["h", 3600], ["m", 60], ["s", 1]] as const) {
    const n = Math.floor(r / size);
    if (n > 0) { parts.push(`${n}${label}`); r -= n * size; }
    if (parts.length === 2) break;
  }
  return parts.join(" ") || "0s";
}

export const formatUtc = (d: Date) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
