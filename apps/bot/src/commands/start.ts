import type { Bot } from "grammy";
import { escapeMarkup, BRAND } from "@hellborn/shared";
import { env } from "../config";
import { cmd, cb } from "../lib/commands";
import { can, isStaff } from "../lib/auth";
import { btn, compose, sendComposed, say, screen } from "../lib/ui";
import { sleep } from "../lib/util";
import { getSetting, getMedia } from "../services/settings";
import { attachReferral, referralLink } from "../services/referrals";
import { enforceGates } from "../services/gates";
import { showFileList, openFile } from "./files";
import { showAccount } from "./account";
import { showReferrals } from "./referrals";
import { showRequests } from "./requests";
import { showGiveaways } from "./giveaways";
import { getMe } from "../services/users";
import type { BotContext, Rows } from "../lib/types";

async function menuRows(): Promise<Rows> {
  const [files, account, referrals, requests, giveaways, help, web] = await Promise.all(
    ["files", "account", "referrals", "requests", "giveaways", "help", "webapp"].map((k) => getSetting(`button.${k}`)),
  );
  const rows: Rows = [
    [btn.cb(files!, "menu:files"), btn.cb(account!, "menu:account")],
    [btn.cb(referrals!, "menu:referrals"), btn.cb(requests!, "menu:requests")],
    [btn.cb(giveaways!, "menu:giveaways"), btn.cb(help!, "menu:help")],
  ];
  if (env.WEB_APP_URL?.startsWith("https://")) rows.push([btn.web(web!, env.WEB_APP_URL)]);
  return rows;
}

const homeRow = async (): Promise<Rows> => [[btn.cb("⬅️ Menu", "menu:home")]];

async function userVars(ctx: BotContext) {
  const u = ctx.dbUser!;
  return {
    name: u.profile?.displayName ?? u.firstName ?? "friend", first_name: u.firstName ?? "friend",
    username: u.telegramUsername ? `@${u.telegramUsername}` : "", brand: BRAND,
    referral_link: await referralLink(ctx.api, u.referralCode),
  } as Record<string, string>;
}

async function playIntro(ctx: BotContext) {
  if (!(await getSetting<boolean>("intro.animation"))) return;
  const frames = (await getSetting("intro.frames")).split("|").filter(Boolean);
  const delay = await getSetting<number>("intro.delay_ms");
  try {
    const m = await ctx.reply(frames[0] ?? BRAND);
    for (const f of frames.slice(1)) { await sleep(delay); await ctx.api.editMessageText(m.chat.id, m.message_id, f); }
    await sleep(delay);
    await ctx.api.editMessageText(m.chat.id, m.message_id, String(await getSetting("brand.title")));
    await sleep(delay);
    await ctx.api.deleteMessage(m.chat.id, m.message_id).catch(() => null);
  } catch { /* the intro is decoration — never block /start on it */ }
}

export async function showMenu(ctx: BotContext) {
  const [title, footer] = await Promise.all([getSetting("menu.title"), getSetting("footer")]);
  const rows = await menuRows();
  const media = await getMedia("menu.media");
  const c = await compose(`${title}\n\n<i>${footer}</i>`, await userVars(ctx), rows);
  if (ctx.callbackQuery) return screen(ctx, `${title}\n\n<i>${footer}</i>`, rows, await userVars(ctx));
  return sendComposed(ctx.api, ctx.chat!.id, c, { media });
}

export async function showHelp(ctx: BotContext) {
  const lines = [
    "<b>❓ HELP</b>", "",
    "<b>Account</b>\n/account · /profile · /editprofile · /setprofilepic · /setwallpaper · /resetwallpaper · /history · /settings · /myfiles",
    "<b>Files</b>\n/files · /search &lt;text&gt; · /fileinfo &lt;id&gt;",
    "<b>Referrals</b>\n/referrals · /leaderboard",
    "<b>Requests</b>\n/request &lt;what you need&gt; · /requests · /myrequests · /reply &lt;#&gt; &lt;text&gt; · /closeRequest &lt;#&gt; · /cancelrequest &lt;#&gt;",
    "<b>Giveaways &amp; access</b>\n/giveaways · /checkjoin",
  ];
  if (isStaff(ctx)) {
    lines.push("", "<b>🛡 STAFF</b>",
      "/adminpanel · /stats · /userinfo · /ban · /unban · /suspend · /terminate · /restore · /broadcast",
      "/addfile · /editfile · /deletefile · /filebroadcast · /setref · /addref · /refstats",
      "/giveaway · /endgiveaway · /cancelgiveaway · /giveawaystats",
      "/addjoingate · /removejoingate · /joingates",
      "/addemoji · /emojis · /removeemoji · /setemoji · /rich · /richpreview · /template",
      "/groups · /registergroup · /enablegroup · /disablegroup · /groupsettings · /groupstats · /setgroupwelcome",
      "/setbot · /setname · /setdescription · /setwelcome · /setmenu · /setmenupic · /setwelcomepic · /setfooter · /settheme · /setbanner · /setbutton · /resetsettings");
    if (ctx.isOwner) lines.push("", "<b>👑 OWNER</b>\n/addadmin · /removeadmin · /admins · /promote · /demote");
  }
  return screen(ctx, lines.join("\n"), await homeRow());
}

export function register(bot: Bot<BotContext>) {
  cmd(bot, "start", {}, async (ctx, args) => {
    const user = ctx.dbUser!;
    if (ctx.chat!.type !== "private") {
      const me = await getMe(ctx.api);
      return say(ctx, "🕷 Open me in private to enter the Empire.", [[btn.url("Open THE HELLBORN EMPIRE", `https://t.me/${me.username}`)]]);
    }
    let note = "";
    let pendingFile: string | null = null;
    if (args.startsWith("r_")) {
      if (ctx.isNewUser) {
        const res = await attachReferral(ctx.api, user, args.slice(2));
        if (res === "ignored") note = "";
      } else note = "\n\n<i>Referral links only count for brand-new accounts.</i>";
    } else if (args.startsWith("f_")) pendingFile = args.slice(2);

    await playIntro(ctx);
    const vars = await userVars(ctx);
    const [welcome, footer, media, rows] = await Promise.all([getSetting("welcome.text"), getSetting("footer"), getMedia("welcome.media"), menuRows()]);
    const title = await getSetting("brand.title");
    const c = await compose(`${escapeMarkup(title)}\n\n${welcome}${note}\n\n<i>${footer}</i>`, vars, rows);
    await sendComposed(ctx.api, ctx.chat!.id, c, { media });

    if (!(await enforceGates(ctx))) return;            // shows the join screen itself
    if (pendingFile) return openFile(ctx, pendingFile);
  });

  cmd(bot, ["menu", "help"], { privateOnly: true }, async (ctx) => {
    const name = ctx.message?.text?.startsWith("/help") ? "help" : "menu";
    return name === "help" ? showHelp(ctx) : showMenu(ctx);
  });

  cb(bot, /^menu:(\w+)$/, undefined, async (ctx, m) => {
    await ctx.answerCallbackQuery();
    switch (m[1]) {
      case "home": return showMenu(ctx);
      case "help": return showHelp(ctx);
      case "files": if (await enforceGates(ctx)) return showFileList(ctx, 0, -1); return;
      case "account": return showAccount(ctx);
      case "referrals": return showReferrals(ctx);
      case "requests": if (await enforceGates(ctx)) return showRequests(ctx, 0); return;
      case "giveaways": return showGiveaways(ctx);
    }
  });
}
