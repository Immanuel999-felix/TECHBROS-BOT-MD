const db = require('../../database');
const settings = require('../../config/settings');

module.exports = {
    name: 'anticall',
    description: 'Automatically reject incoming WhatsApp calls (on/off)',
    ownerOnly: true,
    async execute(sock, m, args) {
        const option = (args[0] || '').toLowerCase();
        if (option === 'on') {
            await db.setSetting('antiCall', true);
            return m.reply('📵 *Anti-Call Enabled!* Incoming calls will be rejected.');
        }
        if (option === 'off') {
            await db.setSetting('antiCall', false);
            return m.reply('📞 *Anti-Call Disabled!*');
        }
        const current = await db.getSetting('antiCall', settings.antiCall);
        return m.reply(`📵 Anti-Call is currently *${current ? 'ON' : 'OFF'}*.\nUsage: *.anticall on | off*`);
    }
};
