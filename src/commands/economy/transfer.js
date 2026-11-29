const db = require('../../database');

module.exports = {
    name: 'transfer',
    aliases: ['pay', 'send'],
    description: 'Send coins to another user (.pay @user 500)',
    async execute(sock, m, args) {
        const target = m.mentionedJid[0] || m.quoted?.sender;
        const amount = parseInt(args.find((a) => !isNaN(a)), 10);

        if (!target || target === m.sender) return m.reply('❌ Tag a valid user to transfer coins to.');
        if (!amount || amount <= 0) return m.reply('❌ Enter a valid positive amount.');

        const senderData = await db.getUser(m.sender);
        if (senderData.wallet < amount) return m.reply('❌ Insufficient wallet balance.');

        const receiverData = await db.getUser(target);
        await db.updateUser(m.sender, { wallet: senderData.wallet - amount });
        await db.updateUser(target, { wallet: receiverData.wallet + amount });

        await m.reply(`💸 Sent *$${amount.toLocaleString()}* to @${target.split('@')[0]}!`, { mentions: [target] });
    }
};
