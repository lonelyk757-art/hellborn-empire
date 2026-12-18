type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const current = (): Level => ((process.env.LOG_LEVEL as Level) in ORDER ? (process.env.LOG_LEVEL as Level) : "info");

/** Minimal structured JSON logger (one line per event) — no dependency, safe for log shippers. */
export function createLogger(scope: string) {
  const write = (level: Level, msg: string, meta?: Record<string, unknown>) => {
    if (ORDER[level] < ORDER[current()]) return;
    const err = meta?.["err"];
    const line = JSON.stringify({
      t: new Date().toISOString(), level, scope, msg,
      ...meta,
      ...(err instanceof Error ? { err: { name: err.name, message: err.message, stack: err.stack } } : {}),
    });
    (level === "error" || level === "warn" ? console.error : console.log)(line);
  };
  return {
    debug: (m: string, x?: Record<string, unknown>) => write("debug", m, x),
    info: (m: string, x?: Record<string, unknown>) => write("info", m, x),
    warn: (m: string, x?: Record<string, unknown>) => write("warn", m, x),
    error: (m: string, x?: Record<string, unknown>) => write("error", m, x),
  };
}
export type Logger = ReturnType<typeof createLogger>;
