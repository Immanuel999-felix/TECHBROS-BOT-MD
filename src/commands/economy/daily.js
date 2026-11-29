const db = require('../../database');

module.exports = {
    name: 'daily',
    description: 'Claim your daily $1,000 Techbros coins',
    async execute(sock, m) {
        const user = await db.getUser(m.sender);
        const cooldown = 24 * 60 * 60 * 1000;
        const now = Date.now();

        if (now - user.lastDaily < cooldown) {
            const remaining = cooldown - (now - user.lastDaily);
            const hours = Math.floor(remaining / 3600000);
            const mins = Math.floor((remaining % 3600000) / 60000);
            return m.reply(`⏳ You already claimed your daily reward! Come back in *${hours}h ${mins}m*.`);
        }

        const reward = 1000;
        await db.updateUser(m.sender, {
            wallet: user.wallet + reward,
            lastDaily: now
        });

        await m.reply(`💰 You claimed *$${reward.toLocaleString()}*!\nNew Wallet Balance: *$${(user.wallet + reward).toLocaleString()}*`);
    }
};
