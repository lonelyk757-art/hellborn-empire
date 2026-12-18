import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyInitData, verifyLoginWidget, signSession, verifySession } from "../src/telegram-auth";
import { loadBotEnv, loadWebEnv } from "../src/env";
import { coerceSetting, SETTING_DEFS } from "../src/settings";
import { parseDuration, formatDuration } from "../src/time";
import { parsePermissions } from "../src/constants";

const TOKEN = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function makeInitData(user: object, authDate: number, token = TOKEN, tamper = false) {
  const params: Record<string, string> = { auth_date: String(authDate), query_id: "AAH", user: JSON.stringify(user) };
  const check = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  const q = new URLSearchParams({ ...params, hash });
  if (tamper) q.set("user", JSON.stringify({ ...user, id: 1 }));
  return q.toString();
}
const now = Date.now();
const nowSec = Math.floor(now / 1000);

test("initData: valid signature is accepted", () => {
  const v = verifyInitData(makeInitData({ id: 9221783613, first_name: "A" }, nowSec), TOKEN, 86400, now);
  assert.equal(v?.user.id, 9221783613);
});
test("initData: tampered user id is rejected", () => {
  assert.equal(verifyInitData(makeInitData({ id: 5, first_name: "A" }, nowSec, TOKEN, true), TOKEN, 86400, now), null);
});
test("initData: wrong bot token is rejected", () => {
  assert.equal(verifyInitData(makeInitData({ id: 5 }, nowSec, "1:other-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxx"), TOKEN, 86400, now), null);
});
test("initData: expired is rejected", () => {
  assert.equal(verifyInitData(makeInitData({ id: 5 }, nowSec - 90000), TOKEN, 86400, now), null);
});
test("initData: garbage / missing hash is rejected", () => {
  assert.equal(verifyInitData("", TOKEN), null);
  assert.equal(verifyInitData("user=%7B%22id%22%3A1%7D", TOKEN), null);
});

test("login widget verification", async () => {
  const { createHash } = await import("node:crypto");
  const data: Record<string, string> = { id: "42", first_name: "X", auth_date: String(nowSec) };
  const check = Object.keys(data).sort().map((k) => `${k}=${data[k]}`).join("\n");
  const hash = createHmac("sha256", createHash("sha256").update(TOKEN).digest()).update(check).digest("hex");
  assert.equal(verifyLoginWidget({ ...data, hash }, TOKEN, 86400, now)?.id, 42);
  assert.equal(verifyLoginWidget({ ...data, id: "43", hash }, TOKEN, 86400, now), null);
});

test("session cookie sign/verify/expiry/tamper", () => {
  const secret = "x".repeat(40);
  const tok = signSession({ uid: "u1", tg: "5", exp: Math.floor(now / 1000) + 60 }, secret);
  assert.equal(verifySession(tok, secret, now)?.tg, "5");
  assert.equal(verifySession(tok + "a", secret, now), null);
  assert.equal(verifySession(tok, "y".repeat(40), now), null);
  assert.equal(verifySession(tok, secret, now + 120_000), null);
});

test("env validation", () => {
  assert.throws(() => loadBotEnv({}), /BOT_TOKEN is required/);
  assert.throws(() => loadBotEnv({ BOT_TOKEN: "bad", DATABASE_URL: "mysql://x" }), /BotFather token/);
  const ok = loadBotEnv({ BOT_TOKEN: TOKEN, DATABASE_URL: "postgresql://u:p@h/db" });
  assert.equal(ok.OWNER_ID, "8828512395");
  assert.throws(() => loadBotEnv({ BOT_TOKEN: TOKEN, DATABASE_URL: "postgresql://u:p@h/db", WEBHOOK_URL: "https://x.y" }), /WEBHOOK_SECRET/);
  assert.throws(() => loadWebEnv({ BOT_TOKEN: TOKEN, DATABASE_URL: "postgresql://u:p@h/db", SESSION_SECRET: "short" }), /SESSION_SECRET/);
});

test("settings coercion", () => {
  assert.deepEqual(coerceSetting("intro.animation", "off"), { ok: true, value: false });
  assert.equal(coerceSetting("theme", "neon").ok, false);
  assert.deepEqual(coerceSetting("theme", "Crimson"), { ok: true, value: "crimson" });
  assert.equal(coerceSetting("intro.delay_ms", "50").ok, false);
  assert.equal(coerceSetting("theme.accent", "red").ok, false);
  assert.equal(coerceSetting("intro.frames", "a|b|c|d|e|f|g").ok, false);
  assert.equal(coerceSetting("nope", "x").ok, false);
  assert.equal(new Set(SETTING_DEFS.map((d) => d.key)).size, SETTING_DEFS.length);
});

test("durations", () => {
  assert.equal(parseDuration("90m"), 5_400_000);
  assert.equal(parseDuration("1d12h"), 129_600_000);
  assert.equal(parseDuration("2"), 7_200_000);
  assert.equal(parseDuration("abc"), null);
  assert.equal(parseDuration("5x"), null);
  assert.equal(formatDuration(3_725_000), "1h 2m");
});

test("permission parsing", () => {
  assert.deepEqual(parsePermissions("files, users").perms, ["FILES", "USERS"]);
  assert.deepEqual(parsePermissions("files,bogus").invalid, ["BOGUS"]);
  assert.ok(parsePermissions("all").perms.length >= 10);
});
