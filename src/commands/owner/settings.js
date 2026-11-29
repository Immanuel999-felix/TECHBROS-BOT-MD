const db = require('../../database');
const settings = require('../../config/settings');

module.exports = {
    name: 'settings',
    aliases: ['set', 'config', 'mode'],
    description: 'View or change Techbros MD settings live (.set <key> <value>)',
    ownerOnly: true,
    async execute(sock, m, args) {
        const key = (args[0] || '').toLowerCase();
        const value = args.slice(1).join(' ').trim();

        const currentPrefix = await db.getSetting('prefix', settings.prefix);
        const currentBotName = await db.getSetting('botName', settings.botName);
        const currentOwnerName = await db.getSetting('ownerName', settings.ownerName);
        const currentAutoView = await db.getSetting('autoViewStatus', settings.autoViewStatus);
        const currentAutoLike = await db.getSetting('autoLikeStatus', settings.autoLikeStatus);
        const currentStatusEmojis = await db.getSetting('statusLikeEmojis', settings.statusLikeEmojis);
        const currentAntiDelete = await db.getSetting('antiDelete', settings.antiDelete);
        const currentAntiCall = await db.getSetting('antiCall', settings.antiCall);
        const currentAutoRead = await db.getSetting('autoReadMessages', settings.autoReadMessages);
        const currentGrabEmojis = await db.getSetting('saveEmojis', ['🔖', '📥', '💾']);
        const currentVvRoute = await db.getSetting('vvRoute', 'chat');

        if (!key) {
            const panel = [
                `⚙️ *${currentBotName.toUpperCase()} LIVE SETTINGS*`,
                ``,
                `• *prefix:* \`${currentPrefix}\``,
                `• *botname:* ${currentBotName}`,
                `• *ownername:* ${currentOwnerName}`,
                `• *autoview:* ${currentAutoView ? 'ON ✅' : 'OFF ❌'}`,
                `• *autolike:* ${currentAutoLike ? 'ON ✅' : 'OFF ❌'}`,
                `• *statusemojis:* ${Array.isArray(currentStatusEmojis) ? currentStatusEmojis.join(' ') : currentStatusEmojis}`,
                `• *antidelete:* ${currentAntiDelete ? 'ON ✅' : 'OFF ❌'}`,
                `• *anticall:* ${currentAntiCall ? 'ON ✅' : 'OFF ❌'}`,
                `• *autoread:* ${currentAutoRead ? 'ON ✅' : 'OFF ❌'}`,
                `• *grabemojis:* ${Array.isArray(currentGrabEmojis) ? currentGrabEmojis.join(' ') : currentGrabEmojis}`,
                `• *vvroute:* ${currentVvRoute}`,
                ``,
                `*How to Change:*`,
                `• \`${currentPrefix}set prefix !\``,
                `• \`${currentPrefix}set autoview on/off\``,
                `• \`${currentPrefix}set vvroute dm\` (or a 234... number)`,
                `• \`${currentPrefix}set grabemojis 🔖,📥,💾,⚡\``
            ].join('\n');

            return m.reply(panel);
        }

        if (!value) {
            return m.reply(`❌ Provide a new value for *${key}*. Example: \`${currentPrefix}set ${key} on\``);
        }

        const boolVal = value.toLowerCase() === 'on' || value.toLowerCase() === 'true';

        switch (key) {
            case 'prefix':
                await db.setSetting('prefix', value);
                settings.prefix = value;
                return m.reply(`✅ Prefix updated to \`${value}\`. Use \`${value}menu\` now.`);
            case 'botname':
                await db.setSetting('botName', value);
                settings.botName = value;
                return m.reply(`✅ Bot Name updated to *${value}*.`);
            case 'ownername':
                await db.setSetting('ownerName', value);
                settings.ownerName = value;
                return m.reply(`✅ Owner Name updated to *${value}*.`);
            case 'autoview':
                await db.setSetting('autoViewStatus', boolVal);
                return m.reply(`👁️ Auto Status View turned *${boolVal ? 'ON' : 'OFF'}*.`);
            case 'autolike':
                await db.setSetting('autoLikeStatus', boolVal);
                return m.reply(`❤️ Auto Status Like turned *${boolVal ? 'ON' : 'OFF'}*.`);
            case 'statusemojis': {
                const list = value.split(/[, ]+/).map((e) => e.trim()).filter(Boolean);
                await db.setSetting('statusLikeEmojis', list);
                settings.statusLikeEmojis = list;
                return m.reply(`✅ Status Like Emojis updated to: ${list.join(' ')}`);
            }
            case 'antidelete':
                await db.setSetting('antiDelete', boolVal);
                return m.reply(`🛡️ Global Anti-Delete turned *${boolVal ? 'ON' : 'OFF'}*.`);
            case 'anticall':
                await db.setSetting('antiCall', boolVal);
                return m.reply(`📵 Anti-Call turned *${boolVal ? 'ON' : 'OFF'}*.`);
            case 'autoread':
                await db.setSetting('autoReadMessages', boolVal);
                settings.autoReadMessages = boolVal;
                return m.reply(`☑️ Auto-Read Messages turned *${boolVal ? 'ON' : 'OFF'}*.`);
            case 'grabemojis': {
                const list = value.split(/[, ]+/).map((e) => e.trim()).filter(Boolean);
                await db.setSetting('saveEmojis', list);
                return m.reply(`🔖 Emoji Grabber triggers updated to: ${list.join(' ')}`);
            }
            case 'vvroute':
                await db.setSetting('vvRoute', value.toLowerCase());
                return m.reply(`✅ Default .vv routing set to: *${value}*`);
            default:
                return m.reply(`❌ Unknown setting \`${key}\`. Send \`${currentPrefix}settings\` to see all available keys.`);
        }
    }
};
