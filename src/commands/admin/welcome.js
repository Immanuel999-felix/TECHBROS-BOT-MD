const db = require('../../database');

module.exports = {
    name: 'welcome',
    description: 'Toggle welcome & goodbye banners (on/off)',
    groupOnly: true,
    adminOnly: true,
    async execute(sock, m, args) {
        const option = (args[0] || '').toLowerCase();
        if (option === 'on') {
            await db.updateGroup(m.chat, { welcome: true, goodbye: true });
            return m.reply('✅ Welcome and Goodbye messages enabled!');
        }
        if (option === 'off') {
            await db.updateGroup(m.chat, { welcome: false, goodbye: false });
            return m.reply('❌ Welcome and Goodbye messages disabled!');
        }
        return m.reply('Usage: *.welcome on* or *.welcome off*');
    }
};
