# HELLBORN EMPIRE Web Dashboard

## Routes
- `/` — public landing page
- `/launch` — Telegram Mini App authentication exchange
- `/dashboard` — authenticated member overview
- `/admin` — role-protected administration console

## Admin console
The console displays recent members, files, requests, registered groups, join gates,
giveaways, custom emoji records and activity logs. It supports publishing/unpublishing
files, changing request status, enabling/disabling registered groups and join gates,
and (owner only) changing member status. Admin actions enforce the matching permission
from the `Admin.permissions` array. Owner identity is resolved from `OWNER_ID`.

## Required environment
Set these at the monorepo root:
- `BOT_TOKEN`
- `DATABASE_URL` (PostgreSQL)
- `OWNER_ID`
- `SESSION_SECRET` (at least 32 characters; use a long random value)
- `NEXT_PUBLIC_APP_URL` (public HTTPS URL)
- `NEXT_PUBLIC_BOT_USERNAME` (username without @)

Set the bot's Mini App URL to `NEXT_PUBLIC_APP_URL/launch` using the bot's existing
web-app configuration. The Mini App must be opened inside Telegram for authentication.

## Run
From the monorepo root, install workspace dependencies, generate the Prisma client,
apply the project's database migrations/schema, then run the web workspace's `dev`
or `build` script. Ensure the bot and web app use the same PostgreSQL database and
the same `BOT_TOKEN` / `OWNER_ID`.

## Security notes
- Telegram initData is HMAC-verified server-side before a session is issued.
- Session cookies are HTTP-only, same-site and secure in production.
- Admin mutations verify the session and request origin.
- Never commit `.env`; rotate any bot token that has been exposed.
- Put rate limiting/WAF protection in front of the app for production.
