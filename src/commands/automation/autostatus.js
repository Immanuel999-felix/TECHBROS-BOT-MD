const db = require('../../database');
const settings = require('../../config/settings');

module.exports = {
    name: 'autostatus',
    aliases: ['statusview', 'autosv'],
    description: 'Toggle auto status view & like (view on/off | like on/off)',
    ownerOnly: true,
    async execute(sock, m, args) {
        const sub = (args[0] || '').toLowerCase();
        const state = (args[1] || '').toLowerCase();

        if (sub === 'view' && ['on', 'off'].includes(state)) {
            await db.setSetting('autoViewStatus', state === 'on');
            return m.reply(`👁️ Auto Status View turned *${state.toUpperCase()}*.`);
        }
        if (sub === 'like' && ['on', 'off'].includes(state)) {
            await db.setSetting('autoLikeStatus', state === 'on');
            return m.reply(`❤️ Auto Status Like turned *${state.toUpperCase()}*.`);
        }

        const currentView = await db.getSetting('autoViewStatus', settings.autoViewStatus);
        const currentLike = await db.getSetting('autoLikeStatus', settings.autoLikeStatus);

        return m.reply(
            `👁️ *Auto-Status Settings*\n• Auto View: ${currentView ? 'ON' : 'OFF'}\n• Auto Like: ${currentLike ? 'ON' : 'OFF'}\n\nUsage:\n*.autostatus view on/off*\n*.autostatus like on/off*`
        );
    }
};
