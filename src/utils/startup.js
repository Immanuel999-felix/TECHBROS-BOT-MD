const { toPnJid } = require('./jid');
const { attachVvCache } = require('./vvCache');
const { getBotBanner } = require('./assets');
const { sendChoice, getUiMode } = require('./ui');

let startupSent = false;

async function sendStartupMessage(sock, commandCount = 0) {
    attachVvCache(sock);

    if (startupSent) return;
    startupSent = true;

    // Wait 3s so initial Signal session rotation finishes
    await new Promise((r) => setTimeout(r, 3000));

    try {
        const prefix = process.env.PREFIX || '.';
        const botName = process.env.BOT_NAME || 'TECHBROS-MD ❄️';
        const mode = (process.env.MODE || 'public').toUpperCase();

        const firstOwner = (process.env.OWNERS || '').split(',').map(s => s.trim()).filter(Boolean)[0];
        const targetJid = firstOwner ? toPnJid(firstOwner) : toPnJid(sock.user?.id);
        if (!targetJid) {
            startupSent = false;
            return;
        }

        console.log(`📨 [STARTUP] Sending startup card to ${targetJid}...`);

        const body =
            `⚡ *System Online & Ready*\n\n` +
            `• *Engine:* Baileys v7 (SQLite WAL)\n` +
            `• *Mode:* ${mode}\n` +
            `• *UI Mode:* ${getUiMode().toUpperCase()}\n` +
            `• *Prefix:* \`${prefix}\`\n` +
            `• *Commands:* ${commandCount || 'Loaded'}\n` +
            `• *Anti-Delete:* ${process.env.ANTIDELETE === 'true' ? 'ON' : 'OFF'}`;

        const choices = [
            {
                label: '📋 Open Menu',
                id: `${prefix}menu`,
                onSelect: async (r) => {
                    try { await require('../commands/general/menu').execute(sock, r, []); }
                    catch (_) { await r.reply(`Type \`${prefix}menu\` to open commands.`); }
                }
            },
            {
                label: '⚡ Ping / Status',
                id: `${prefix}ping`,
                onSelect: (r) => r.reply(`🏓 *${botName}* is online!\n⏱️ Uptime: ${Math.floor(process.uptime())}s`)
            }
        ];

        const links = process.env.CHANNEL_URL
            ? [{ label: '📢 Official Channel', url: process.env.CHANNEL_URL }]
            : [];

        // Pull dynamic 3D banner from TECHBROS-ASSETS (falls back to local assets.js if offline)
        const bannerImg = (await sock.brand?.getImage()) || getBotBanner();

        await sendChoice(sock, targetJid, {
            title: botName,
            body,
            footer: 'Powered by Realest_ice❄️ & VIDZ 🤟🏻',
            image: bannerImg,
            choices,
            links
        });

        console.log(`✅ [STARTUP] Delivered to ${targetJid}`);
    } catch (err) {
        startupSent = false;
        console.error('[STARTUP MSG ERROR]:', err.message);
    }
}

module.exports = { sendStartupMessage };
