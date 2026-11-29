const db = require('../../database');

module.exports = {
    name: 'ban',
    description: 'Ban or unban a user (.ban @user | .ban off @user)',
    ownerOnly: true,
    async execute(sock, m, args) {
        const unban = args[0]?.toLowerCase() === 'off';
        const target = m.mentionedJid[0] || m.quoted?.sender;
        if (!target) return m.reply('❌ Tag a user or reply to their message.');

        await db.updateUser(target, { banned: !unban });
        await m.reply(
            unban
                ? `✅ Unbanned @${target.split('@')[0]}.`
                : `🚫 Banned @${target.split('@')[0]} from using Techbros MD.`,
            { mentions: [target] }
        );
    }
};
