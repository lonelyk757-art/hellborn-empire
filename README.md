# 𓆤 THE HELLBORN EMPIRE

Telegram file-sharing and referral platform: **grammY bot** + **Next.js Mini App/dashboard** + **PostgreSQL/Prisma**.

## Requirements
- Node.js 20.9+ (Node 22 LTS recommended)
- PostgreSQL 14+
- A Telegram bot token from [@BotFather](https://t.me/BotFather)

## First-time setup

```bash
cp .env.example .env
# Edit .env and set BOT_TOKEN, DATABASE_URL, OWNER_ID,
# NEXT_PUBLIC_BOT_USERNAME, and a random SESSION_SECRET (32+ characters).
npm install
npm run db:generate
npm run db:push
npm run typecheck
npm run test
```

`db:push` is the correct first-run setup for this archive: it synchronizes the Prisma schema directly because no committed Prisma migration history is included. For a production database, create and review migrations in a development database before switching to `db:deploy`.

## Run locally

```bash
npm run dev:bot
# In another terminal:
npm run dev:web
```

Open the site, open the bot, press **Start**, and launch the Mini App from the bot's menu button. The `/launch` route verifies Telegram's signed `initData`; it never accepts a Telegram user ID supplied by the browser. The dashboard then validates the signed, httpOnly session cookie on the server.

## Environment

- `BOT_TOKEN`: BotFather token. Keep it private; never commit `.env`.
- `OWNER_ID`: Telegram numeric owner ID (default in code: `8828512395`).
- `DATABASE_URL`: PostgreSQL connection string.
- `NEXT_PUBLIC_BOT_USERNAME`: bot username without `@`.
- `SESSION_SECRET`: at least 32 random characters; generate with `openssl rand -hex 32`.
- `WEB_APP_URL`: public HTTPS Mini App URL in production.
- `STORAGE_CHANNEL_ID`: optional private channel where the bot stores backup copies; bot must be an admin.

The dashboard currently provides authenticated account details and live counts for the user's unlocked files, valid referrals, open requests, active giveaways, and network totals. File operations, requests, referrals, giveaways, and administrative actions remain in the Telegram bot; the web admin console and full web CRUD are not implemented in this release.

## Telegram setup
1. Create the bot with BotFather and put its new token in `.env`.
2. Set the bot's Mini App URL/menu button to the deployed HTTPS site. The bot must have `WEB_APP_URL` set as well.
3. Add the bot to any groups/channels it needs to manage. For join gates and backup channels, grant the required admin permissions.
4. For durable file backups, create a private storage channel, add the bot as admin, and set `STORAGE_CHANNEL_ID`.

## Production

```bash
npm install
npm run db:generate
npm run db:push   # initial schema provisioning only; use reviewed migrations for ongoing production changes
npm run typecheck
npm run build:web
npm run start:bot
npm run start:web
```

Run the bot and web app as separate long-lived services behind HTTPS. Configure `WEB_APP_URL` and `NEXT_PUBLIC_APP_URL` to the public site URL. Use a process manager and regular PostgreSQL backups. Do not run multiple bot polling instances with the same token.

## Premium custom emoji

The bot stores real Telegram `custom_emoji_id` values obtained from message entities or stickers. Premium custom emoji rendering is subject to Telegram's current Bot API restrictions and account eligibility; the bot's fallback text is used when Telegram rejects an entity.

## Security checklist
- Never share or commit `.env`; `.gitignore` excludes it.
- Regenerate any token that has been pasted into a chat or shared archive.
- Use HTTPS in production and a unique random `SESSION_SECRET`.
- Restrict the PostgreSQL user to this application's database.
- Back up PostgreSQL and test restores.

## Included brand artwork
The `assets/` directory contains the menu, welcome, and website banner images. See `assets/README.txt` for the exact Telegram setup commands. The artwork is included as local files; it must be uploaded to Telegram using the owner commands before the bot can store its Telegram media references.


## NexusBotPanel configuration

See `NEXUSBOTPANEL-SETUP.md` for the environment variables, PostgreSQL setup, and the separate bot/web process requirement. Copy `.env.example` to `.env` and replace all sample values before starting the applications.
