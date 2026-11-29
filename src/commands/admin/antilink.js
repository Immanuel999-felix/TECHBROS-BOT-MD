const db = require('../../database');

module.exports = {
    name: 'antilink',
    description: 'Toggle WhatsApp link blocker (on/off/delete/warn/kick)',
    groupOnly: true,
    adminOnly: true,
    botAdminOnly: true,
    async execute(sock, m, args) {
        const option = (args[0] || '').toLowerCase();
        const group = await db.getGroup(m.chat);

        if (option === 'on') {
            await db.updateGroup(m.chat, { antilink: true });
            return m.reply(`✅ *Anti-Link Enabled* (Mode: ${group.antilinkAction})`);
        }
        if (option === 'off') {
            await db.updateGroup(m.chat, { antilink: false });
            return m.reply('❌ *Anti-Link Disabled*');
        }
        if (['delete', 'warn', 'kick'].includes(option)) {
            await db.updateGroup(m.chat, { antilink: true, antilinkAction: option });
            return m.reply(`✅ *Anti-Link Enabled* with action set to *${option.toUpperCase()}*.`);
        }

        return m.reply(
            `🛡️ *Anti-Link Settings*\n• Status: ${group.antilink ? 'ON' : 'OFF'}\n• Action: ${group.antilinkAction}\n\nUsage: *.antilink on | off | delete | warn | kick*`
        );
    }
};
