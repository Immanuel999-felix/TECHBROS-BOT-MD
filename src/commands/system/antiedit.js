const db = require('../../database');

module.exports = {
    name: 'antiedit',
    aliases: ['ae'],
    ownerOnly: true,
    description: 'Toggle Anti-Edit detection (on/off)',

    async execute(sock, m, args = []) {
        const action = (args[0] || '').toLowerCase();

        if (!['on', 'off'].includes(action)) {
            const current = await db.getSetting('antiEdit', 'off');
            return m.reply(`✏️ *Anti-Edit:* \`${String(current).toUpperCase()}\`\nUse \`.antiedit on\` or \`.antiedit off\``);
        }

        await db.setSetting('antiEdit', action);
        return m.reply(`✅ *Anti-Edit* is now *${action.toUpperCase()}*.`);
    }
};
