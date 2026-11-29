module.exports = {
    name: 'tagall',
    aliases: ['everyone'],
    description: 'Mention every member in a numbered list',
    groupOnly: true,
    adminOnly: true,
    async execute(sock, m, args) {
        const participants = m.groupMetadata.participants.map((p) => p.id);
        const note = args.join(' ') || 'Group Mention';
        let text = `📢 *${note}*\n\n`;
        participants.forEach((jid, idx) => {
            text += `${idx + 1}. @${jid.split('@')[0]}\n`;
        });
        await sock.sendMessage(m.chat, { text: text.trim(), mentions: participants });
    }
};
