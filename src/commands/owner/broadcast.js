const db = require('../../database');
const queue = require('../../core/queue');
const settings = require('../../config/settings');

module.exports = {
    name: 'broadcast',
    aliases: ['bc'],
    description: 'Broadcast an announcement to all registered groups',
    ownerOnly: true,
    async execute(sock, m, args) {
        const message = args.join(' ') || m.quoted?.text;
        if (!message) return m.reply('❌ Provide a message to broadcast.');

        const groups = await db.getAllGroups();
        if (groups.length === 0) return m.reply('⚠️ No groups saved in database yet.');

        await m.reply(`📡 Queuing broadcast to *${groups.length}* groups via Anti-Ban Queue...`);

        const banner = `📢 *${settings.botName.toUpperCase()} BROADCAST*\n\n${message}`;
        for (const groupJid of groups) {
            queue.enqueue(sock, groupJid, { text: banner }, {}, false).catch(() => {});
        }
    }
};
