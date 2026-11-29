module.exports = {
    name: 'unmute',
    aliases: ['open', 'unlock'],
    description: 'Allow all members to send messages in the group',
    groupOnly: true,
    adminOnly: true,
    botAdminOnly: true,
    async execute(sock, m) {
        await sock.groupSettingUpdate(m.chat, 'not_announcement');
        await m.reply('🔓 Group unmuted. All participants can send messages.');
    }
};
