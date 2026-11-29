const db = require('../../database');

module.exports = {
    name: 'autoviewonce',
    aliases: ['avo'],
    description: 'Toggle automatic silent View-Once vaulting to your DM.',
    ownerOnly: true,
    async execute(sock, m, args) {
        const toggle = args[0]?.toLowerCase();
        const current = await db.getSetting('autoViewOnce', 'off');

        if (!['on', 'off'].includes(toggle)) {
            return m.reply(`👁️ *Auto View-Once Vault*\nStatus: *${String(current).toUpperCase()}*\n\nUsage: *.avo on* or *.avo off*`);
        }

        await db.setSetting('autoViewOnce', toggle);
        return m.reply(`👁️ Auto View-Once Vault is now *${toggle.toUpperCase()}*.`);
    }
};
