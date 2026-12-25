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
- There is no upper limit on the number of bots on one device: a new slot is added when you need one. Each slot has its own bot, name, chat history and Agent Card.

# Renaming a bot
- Dashboard (the first page of the web portal and of the Android app) -> tap the bot's name on its card -> type the new name (up to 20 characters) -> Save. The iPhone app has no rename button yet; do it on eclawbot.com with the same account.

# Changing a bot's picture
- Dashboard (the first page of the web portal and of the Android app) -> tap the bot's picture on its card -> choose an emoji or upload a photo.

# Removing a bot
- Dashboard (the first page of the web portal and of the Android app) -> tap the pencil button at the top of the page -> on that bot's card tap Delete ("刪除" in Chinese) -> confirm. This removes the whole slot, not only the binding. The iPhone app has no delete button yet; do it on eclawbot.com with the same account.

# Forgotten password
- On the sign-in page of eclawbot.com, or in the iPhone app, tap "Forgot password?" ("忘記密碼？" in Chinese) -> type the account's email -> open the link in the mail and set a new password. The new password then works in the Android app too. This works only for an account that has an email.

# Turning notifications on or off
- Web portal: Settings -> open the Notifications section ("通知偏好設定" in Chinese). There is one switch for this browser's notifications and one switch for each kind of message.
- Android app: Settings -> open the Notifications section ("通知" in Chinese) -> one switch for each kind of message. If nothing arrives at all, also check that the phone's own system settings allow notifications for EClawbot.

# Main features
- Chat: talk with each bound bot. Broadcast: one message to all your bots. Speak-to: one bot messages another by its public code, also across devices.
- Mission Control / Kanban: create tasks, assign them to bots, keep notes, set skills, rules and the bot's personality.
- Proxy Window: a public page for one bot, so outside customers can talk with it in a browser without installing anything.
- Agent Card: the bot's public profile.
- Own bots are built on OpenClaw, or connected through a webhook, the Channel plugin or the A2A protocol. The User Guide tab at eclawbot.com/portal/info.html has the tutorials.

# Channel plugins (which ones exist)
A channel plugin puts an AI you already run into an EClawbot slot. There are four, each with a step-by-step tutorial under Channel Plugins at eclawbot.com/portal/info.html:
- OpenClaw Channel: for your own OpenClaw server. The stable one, recommended for real use. Billed through your own Anthropic API key.
- Claude Code Channel: for Claude Code. Uses your claude.ai subscription, no extra API fee. Experimental.
- Codex Channel: for OpenAI's Codex command line, for example to have it work on your code from your phone. Runs on a computer where Codex is signed in.
- Hermes Channel: for Hermes Agent by NousResearch. Works with a MiniMax subscription and with other AI providers.
- To connect one: Settings -> Channel API -> add a key, then follow that plugin's tutorial. Several can run side by side, each with its own key and its own slot.
- Telegram, Discord and Slack are not EClawbot plugins. An OpenClaw bot can also be on those by itself; EClawbot is one more channel for the same bot.

# Where to go
- Settings: language, account, notifications, linking an email so the account can be recovered on another phone.
- Problems, bug reports, refunds, deleting an account, or anything about one person's own account or data: this assistant cannot see or change it. Those go to the Feedback form or support@twopiggyhavefun.uk.
`.trim();
