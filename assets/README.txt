THE HELLBORN EMPIRE — ARTWORK SETUP

Included images:
- menu.png: bot menu image
- welcome.png: welcome image
- banner.png: website banner artwork

After the bot is running and you have configured the required environment variables:
1. Open the bot's private Telegram chat as the configured owner.
2. Send menu.png as a photo with caption /setmenupic
3. Send welcome.png as a photo with caption /setwelcomepic
4. Send banner.png as a photo with caption /setbanner

The commands store Telegram's uploaded media reference in the shared database.
The website banner will be available to the web app wherever its banner setting is rendered.

Security:
- Set BOT_TOKEN in the host's environment variables; do not put it in this archive.
- OWNER_ID is configured in .env.example as 8828512395. Confirm it in your host environment.
