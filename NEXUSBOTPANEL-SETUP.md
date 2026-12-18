# NexusBotPanel environment setup — THE HELLBORN EMPIRE

The project already reads its runtime configuration from environment variables at the
monorepo root. Do not put real credentials into source files or share them in screenshots.

## Required variables

| Variable | What to enter |
|---|---|
| `BOT_TOKEN` | A newly generated token from BotFather |
| `OWNER_ID` | `8828512395` |
| `DATABASE_URL` | PostgreSQL connection string supplied by your database host |
| `SESSION_SECRET` | A private random string of at least 32 characters |
| `NEXT_PUBLIC_BOT_USERNAME` | Bot username without the `@` |
| `NEXT_PUBLIC_APP_URL` | Public HTTPS URL of the deployed website |
| `WEB_APP_URL` | Same public HTTPS website URL |

`DATABASE_URL`, bot username, and website URL cannot be filled with working values until
the PostgreSQL provider, bot username, and web hosting/domain are known. Do not leave
the sample values in place for production.

## Setup

1. Copy `.env.example` to `.env` in the project root.
2. Replace every sample value with the real value from your providers.
3. Keep `.env` private; do not include it in public uploads or screenshots.
4. Both the bot and website must use the same `DATABASE_URL`, `BOT_TOKEN`, and `OWNER_ID`.
5. Set `WEB_APP_URL` and `NEXT_PUBLIC_APP_URL` to the public HTTPS website origin
   (no `/launch` suffix). The Telegram Mini App entry point is `/launch`.
6. Generate Prisma and prepare the database using the commands in `README.md`.

## Important hosting note

This repository contains two applications: a Telegram bot and a Next.js website.
They need separate running processes/services in production. A single bot startup process
does not automatically keep the Next.js website running. Confirm that the hosting plan
supports a second service or deploy the web app on a separate Node.js host.

## Session secret

Generate a unique random secret on a trusted local terminal, for example:

    openssl rand -hex 32

Paste the generated output into `SESSION_SECRET` in your private `.env` or hosting
environment variables. Do not send it in chat.
