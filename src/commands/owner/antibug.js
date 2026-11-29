const db = require('../../database');

module.exports = {
    name: 'antibug',
    aliases: ['antivirus', 'antivirtex', 'shield'],
    category: 'owner',
    description: 'Toggle automatic Anti-Bug / Anti-Virus protection.',
    async execute(sock, m, args) {
        const action = (args[0] || '').toLowerCase();

        if (!['on', 'off', 'status'].includes(action)) {
            const current = await db.getSetting('antibug', 'on');
            return m.reply(
                `🛡️ *TECHBROS ANTI-BUG SHIELD*\n\n` +
                `*Status:* ${current === 'on' ? '🟢 ACTIVE' : '🔴 OFF'}\n\n` +
                `*Usage:*\n` +
                `• \`.antibug on\` — Enable protection\n` +
                `• \`.antibug off\` — Disable protection`
            );
        }

        if (action === 'status') {
            const current = await db.getSetting('antibug', 'on');
            return m.reply(`🛡️ Anti-Bug Shield is currently: *${current.toUpperCase()}*`);
        }

        await db.setSetting('antibug', action);
        await m.reply(
            action === 'on'
                ? '🛡️ *Anti-Bug Shield ACTIVATED.* Crash & lag payloads will be auto-blocked and wiped.'
                : '⚠️ *Anti-Bug Shield DISABLED.*'
        );
    }
};
