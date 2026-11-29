module.exports = {
    name: 'promote',
    aliases: ['admin'],
    description: 'Promote a member to group admin',
    groupOnly: true,
    adminOnly: true,
    botAdminOnly: true,
    async execute(sock, m) {
        const target = m.mentionedJid[0] || m.quoted?.sender;
        if (!target) return m.reply('❌ Tag a user or reply to their message.');
        await sock.groupParticipantsUpdate(m.chat, [target], 'promote');
        await m.reply(`👑 @${target.split('@')[0]} is now a group admin!`, { mentions: [target] });
    }
};
