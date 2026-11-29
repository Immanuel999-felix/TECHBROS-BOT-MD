module.exports = {
    name: 'kick',
    aliases: ['remove'],
    description: 'Remove a member from the group',
    groupOnly: true,
    adminOnly: true,
    botAdminOnly: true,
    async execute(sock, m) {
        const target = m.mentionedJid[0] || m.quoted?.sender;
        if (!target) return m.reply('❌ Tag a user or reply to their message to kick them.');
        await sock.groupParticipantsUpdate(m.chat, [target], 'remove');
        await m.reply(`✅ Removed @${target.split('@')[0]} from the group.`, { mentions: [target] });
    }
};
