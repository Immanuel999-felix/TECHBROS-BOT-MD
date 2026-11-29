module.exports = {
    name: 'mute',
    aliases: ['close', 'lock'],
    description: 'Restrict group messages to admins only',
    groupOnly: true,
    adminOnly: true,
    botAdminOnly: true,
    async execute(sock, m) {
        await sock.groupSettingUpdate(m.chat, 'announcement');
        await m.reply('🔒 Group muted. Only admins can send messages now.');
    }
};
