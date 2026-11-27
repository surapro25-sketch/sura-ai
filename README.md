# SURA GPT Telegram Worker

A native Telegram bot backend deployed as a separate Cloudflare Worker.

## Cloudflare bindings
- `DB`: existing D1 database `sura-gpt-history`
- `AI`: Workers AI binding

## Required Worker secrets
Set these in Cloudflare Worker Settings → Variables and Secrets:
- `BOT_TOKEN`: Telegram bot token for @SuraGPT_Assistant_bot
- `WEBHOOK_SECRET`: random 32+ character secret

Then visit:
`https://sura-gpt-telegram.1surapro25.workers.dev/setup?key=YOUR_WEBHOOK_SECRET`

## Endpoints
- `GET /` service status
- `GET /health` binding status
- `GET /setup?key=...` register Telegram webhook
- `POST /telegram` Telegram webhook

The Worker reuses the existing D1 schema and does not run destructive migrations.

## Current implementation
- Telegram persistent reply keyboard
- Conversation creation and history persistence
- Workers AI chat
- Connected plugin listing from `user_plugins`

Email OTP delivery and OAuth provider setup require their respective provider secrets/configuration and are not yet active in this first deployment.
