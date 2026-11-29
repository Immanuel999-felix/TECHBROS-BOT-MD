const db = require('../../database');
const settings = require('../../config/settings');

module.exports = {
    name: 'antidelete',
    aliases: ['antidel'],
    description: 'Toggle Anti-Delete message recovery (on/off)',
    async execute(sock, m, args) {
        const option = (args[0] || '').toLowerCase();

        if (m.isGroup) {
            if (!m.isAdmin) return m.reply('❌ Only group admins can toggle group Anti-Delete.');
            const group = await db.getGroup(m.chat);
            if (option === 'on') {
                await db.updateGroup(m.chat, { antidelete: true });
                return m.reply('🛡️ *Group Anti-Delete Enabled!* Deleted messages will be recovered.');
            }
            if (option === 'off') {
                await db.updateGroup(m.chat, { antidelete: false });
                return m.reply('❌ *Group Anti-Delete Disabled!*');
            }
            return m.reply(`🛡️ Group Anti-Delete is currently *${group.antidelete ? 'ON' : 'OFF'}*.\nUsage: *.antidelete on | off*`);
        } else {
            if (!m.isOwner) return m.reply('❌ Only the bot owner can toggle global Anti-Delete.');
            const current = await db.getSetting('antiDelete', settings.antiDelete);
            if (option === 'on') {
                await db.setSetting('antiDelete', true);
                return m.reply('🛡️ *Global Anti-Delete Enabled!*');
            }
            if (option === 'off') {
                await db.setSetting('antiDelete', false);
                return m.reply('❌ *Global Anti-Delete Disabled!*');
            }
            return m.reply(`🛡️ Global Anti-Delete is currently *${current ? 'ON' : 'OFF'}*.\nUsage: *.antidelete on | off*`);
        }
    }
};
