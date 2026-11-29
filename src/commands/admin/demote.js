module.exports = {
    name: 'demote',
    aliases: ['unadmin'],
    description: 'Demote an admin to regular member',
    groupOnly: true,
    adminOnly: true,
    botAdminOnly: true,
    async execute(sock, m) {
        const target = m.mentionedJid[0] || m.quoted?.sender;
        if (!target) return m.reply('❌ Tag an admin or reply to their message.');
        await sock.groupParticipantsUpdate(m.chat, [target], 'demote');
        await m.reply(`📉 @${target.split('@')[0]} has been demoted.`, { mentions: [target] });
    }
};
