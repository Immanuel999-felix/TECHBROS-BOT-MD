# 🚀 Techbros MD

Enterprise-grade, multi-file WhatsApp Multi-Device bot built with `@whiskeysockets/baileys`.

## Core Features
- **Dual Database Architecture:** Switch seamlessly between **MongoDB (Mongoose)** and **SQLite (`better-sqlite3`)** in `.env`.
- **Auto Status Viewer & Liker:** Automatically views contacts' WhatsApp Status updates and reacts with custom emojis.
- **Anti-Delete Engine:** Caches messages in memory + SQLite and recovers deleted text, photos, videos, stickers, and voice notes directly to your chat or owner inbox.
- **Anti-Call Protection:** Optional automatic call rejection with warning message.
- **Full Group Moderation:** Anti-Link (Delete / Warn / Kick), Welcome & Goodbye banners, Mute/Unmute, Hidetag, Tagall, Warn system, Kick/Promote/Demote.
- **Economy & Leveling:** Daily rewards, wallet/bank transfers, leaderboard, XP & levels.
- **Media & Tools:** Sticker maker, View-Once revealer, AI assistant, Sticker-to-Image, QR generator, Group info.

## Setup
1. `npm install`
2. `cp .env.example .env` and edit your `OWNERS`, `PAIRING_NUMBER`, and `DB_TYPE` (`sqlite` or `mongo`).
3. `npm start`
