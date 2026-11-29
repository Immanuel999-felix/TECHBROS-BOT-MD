module.exports = {
    name: 'hidetag',
    aliases: ['ht', 'announce'],
    description: 'Tag all group members invisibly',
    groupOnly: true,
    adminOnly: true,
    async execute(sock, m, args) {
        const participants = m.groupMetadata.participants.map((p) => p.id);
        const message = args.join(' ') || m.quoted?.text || '📢 Attention everyone!';
        await sock.sendMessage(m.chat, { text: message, mentions: participants });
    }
};
