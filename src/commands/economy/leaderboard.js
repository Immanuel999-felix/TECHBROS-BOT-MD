const db = require('../../database');

module.exports = {
    name: 'leaderboard',
    aliases: ['lb', 'rich'],
    description: 'View the top 10 richest Techbros MD users',
    async execute(sock, m) {
        const top = await db.getTopUsers(10);
        if (!top.length) return m.reply('No economy data yet.');

        let text = `🏆 *TECHBROS MD RICHEST LEADERBOARD*\n\n`;
        const mentions = [];

        top.forEach((u, i) => {
            const total = (u.wallet || 0) + (u.bank || 0);
            mentions.push(u.jid);
            text += `${i + 1}. @${u.jid.split('@')[0]} — *$${total.toLocaleString()}* (Lvl ${u.level})\n`;
        });

        await m.reply(text.trim(), { mentions });
    }
};
