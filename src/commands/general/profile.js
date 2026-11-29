const db = require('../../database');

module.exports = {
    name: 'profile',
    aliases: ['me', 'stats'],
    description: 'View user profile, level, XP and wallet balance',
    async execute(sock, m) {
        const target = m.mentionedJid[0] || m.quoted?.sender || m.sender;
        const user = await db.getUser(target);

        const text = [
            `👤 *TECHBROS MD PROFILE*`,
            `• *User:* @${target.split('@')[0]}`,
            `• *Level:* ${user.level} (${user.xp} XP)`,
            `• *Wallet:* $${user.wallet.toLocaleString()}`,
            `• *Bank:* $${user.bank.toLocaleString()}`,
            `• *Commands Used:* ${user.commandsUsed}`,
            `• *Status:* ${user.banned ? '🚫 Banned' : '✅ Active'}`
        ].join('\n');

        await m.reply(text, { mentions: [target] });
    }
};
