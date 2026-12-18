import { createServer } from "node:http";
import { Bot, webhookCallback } from "grammy";
import { prisma } from "@hellborn/database";
import { env, log, OWNER_ID } from "./config";
import type { BotContext } from "./lib/types";
import { installErrorHandler, loadUser, rateLimit } from "./middleware/core";
import { startOutbox } from "./services/outbox";
import { startScheduler } from "./services/jobs";
import { recoverGiveaways, registerGiveawayJobs } from "./services/giveaways";
import * as start from "./commands/start";
import * as account from "./commands/account";
import * as referrals from "./commands/referrals";
import * as files from "./commands/files";
import * as requests from "./commands/requests";
import * as giveaways from "./commands/giveaways";
import * as joingates from "./commands/joingates";
import * as emoji from "./commands/emoji";
import * as groups from "./commands/groups";
import * as customize from "./commands/customize";
import * as admin from "./commands/admin";

const USER_COMMANDS = [
  ["start", "Open the Empire"], ["menu", "Main menu"], ["account", "Your account"], ["profile", "Your profile"], ["editprofile", "Edit name, handle, bio"],
  ["files", "Browse files"], ["search", "Search files"], ["myfiles", "Your unlocked files"], ["referrals", "Your referral link & stats"],
  ["leaderboard", "Top referrers"], ["request", "Request a file"], ["requests", "Request board"], ["myrequests", "Your requests"],
  ["giveaways", "Active giveaways"], ["checkjoin", "Re-check required channels"], ["history", "Account history"], ["settings", "Notification settings"], ["help", "All commands"],
] as const;

async function main() {
  await prisma.$connect();
  const bot = new Bot<BotContext>(env.BOT_TOKEN);

  installErrorHandler(bot);
  bot.use(rateLimit);
  bot.use(loadUser);
  for (const m of [start, account, referrals, files, requests, giveaways, joingates, emoji, groups, customize, admin]) m.register(bot);
  // fallback for stale buttons
  bot.on("callback_query:data", (ctx) => ctx.answerCallbackQuery({ text: "This button has expired.", show_alert: false }));

  await bot.init();
  log.info("bot identity", { username: bot.botInfo.username, id: bot.botInfo.id });
  await bot.api.setMyCommands(USER_COMMANDS.map(([command, description]) => ({ command, description })));

  registerGiveawayJobs(bot.api);
  const recovered = await recoverGiveaways();
  const stopScheduler = startScheduler();
  const stopOutbox = startOutbox(bot.api);
  log.info("workers started", { activeGiveaways: recovered });

  const allowed = ["message", "callback_query", "my_chat_member"] as const;
  const server = createServer(async (req, res) => {
    if (req.url === "/healthz") {
      try { await prisma.$queryRaw`SELECT 1`; res.writeHead(200).end("ok"); } catch { res.writeHead(503).end("db down"); }
      return;
    }
    if (env.WEBHOOK_URL && req.url === "/webhook") return (webhookCallback(bot, "http", { secretToken: env.WEBHOOK_SECRET }) as (req: unknown, res: unknown) => Promise<void>)(req, res);
    res.writeHead(404).end();
  });
  server.listen(env.BOT_PORT, () => log.info("http server listening", { port: env.BOT_PORT, webhook: Boolean(env.WEBHOOK_URL) }));

  let stopPolling: (() => Promise<void>) | undefined;
  if (env.WEBHOOK_URL) {
    await bot.api.setWebhook(`${env.WEBHOOK_URL.replace(/\/$/, "")}/webhook`, { secret_token: env.WEBHOOK_SECRET, allowed_updates: [...allowed] });
  } else {
    await bot.api.deleteWebhook({ drop_pending_updates: false });
    void bot.start({ allowed_updates: [...allowed], onStart: (me) => log.info("long polling started", { username: me.username, owner: OWNER_ID }) });
    stopPolling = () => bot.stop();
  }

  const shutdown = async (sig: string) => {
    log.info("shutting down", { sig });
    stopScheduler(); stopOutbox();
    await stopPolling?.();
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

process.on("unhandledRejection", (err) => log.error("unhandledRejection", { err: err instanceof Error ? err : new Error(String(err)) }));
main().catch((err) => { log.error("fatal startup error", { err }); process.exit(1); });
