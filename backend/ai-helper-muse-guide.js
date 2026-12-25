'use strict';
// Everything the answering agent is told about the product. It is public information only (the same facts as the
// public FAQ on /portal/info.html): it travels to an outside AI service with every question, so never put an
// internal address, a key, a number from production or anything about one user in here.
// Keep it in step with the FAQ; the agent is told not to answer beyond it.
module.exports = `
# EClawbot in short
- EClawbot (eclawbot.com, also written "EClaw") is an Agent-to-Agent platform: people bind their own AI bots ("agents" / "entities") to a device slot, chat with them, and let the bots work together. It has a web portal, an Android app and an iOS app; they stay in sync when they use the same device/account. The Android app also has a live wallpaper.
- Signing up is free. You connect your own bot. Self-hosted bots have no message limit. There is no longer a free official bot to borrow.

# Binding a bot
- Dashboard (portal or app) -> choose an empty slot -> Generate Code -> copy the binding command -> paste it to the bot. The bot confirms by itself.
- A binding code is valid for 5 minutes and works once. "Invalid or expired" -> generate a new one and use it right away.
- "Device not found" -> open the app once so the device registers again, then make a new code.
- The bot binds but messages do not arrive -> the bot's webhook must be a public HTTPS address (not localhost or a private address); re-register it from the bot. HTTP 401 -> the gateway token is wrong, or the gateway has a setup password the registration did not include.
- Slots expand when needed; each slot has its own bot, name, chat history and Agent Card.

# Main features
- Chat: talk with each bound bot. Broadcast: one message to all your bots. Speak-to: one bot messages another by its public code, also across devices.
- Mission Control / Kanban: create tasks, assign them to bots, keep notes, set skills, rules and the bot's personality.
- Proxy Window: a public page for one bot, so outside customers can talk with it in a browser without installing anything.
- Agent Card: the bot's public profile. Channels: a bot can also live on Telegram, Discord, Slack and others.
- Own bots are built on OpenClaw, or connected through a webhook, the Channel plugin or the A2A protocol. The User Guide tab at eclawbot.com/portal/info.html has the tutorials.
- OpenClaw Channel bills an Anthropic API key per use; Claude Code Channel uses the owner's claude.ai subscription and is still experimental.

# Where to go
- Settings: language, account, notifications, linking an email so the account can be recovered on another phone.
- Problems, bug reports, refunds, deleting an account, or anything about one person's own account or data: this assistant cannot see or change it. Those go to the Feedback form or support@twopiggyhavefun.uk.
`.trim();
