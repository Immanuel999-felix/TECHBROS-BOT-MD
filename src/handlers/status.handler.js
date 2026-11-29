const settings = require('../config/settings');
const db = require('../database');

exports.handleStatusUpdate = async (sock, msg) => {
    try {
        if (msg.key.remoteJid !== 'status@broadcast') return;
        if (msg.key.fromMe) return;

        if (!msg.message || msg.message.protocolMessage || msg.message.reactionMessage) return;

        const autoView = await db.getSetting('autoViewStatus', settings.autoViewStatus);
        const autoLike = await db.getSetting('autoLikeStatus', settings.autoLikeStatus);

        if (!autoView) return;

        let participant = msg.key.participant || msg.participant;
        if (!participant) return;

        if (participant.endsWith('@lid') && sock.signalRepository?.lidMapping?.getPNForLID) {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(participant).catch(() => null);
            if (pn) participant = pn;
        }

        // Strip device suffix (e.g. "233549174866:0@s.whatsapp.net" -> "233549174866@s.whatsapp.net")
        const cleanNumber = participant.split('@')[0].split(':')[0];
        const cleanParticipant = `${cleanNumber}@s.whatsapp.net`;
        const botJid = (sock.user?.id || '').split('@')[0].split(':')[0] + '@s.whatsapp.net';

        await sock.readMessages([msg.key]);

        if (autoLike) {
            const emojis = settings.statusLikeEmojis;
            const randomEmoji = emojis[Math.floor(Math.random() * emojis.length)].trim();

            await sock.sendMessage(
                'status@broadcast',
                {
                    react: {
                        text: randomEmoji,
                        key: msg.key
                    }
                },
                {
                    statusJidList: [cleanParticipant, botJid]
                }
            );
            console.log(`❤️ [STATUS] Viewed & Liked (${randomEmoji}) status from ${cleanNumber}`);
        } else {
            console.log(`👁️ [STATUS] Viewed status from ${cleanNumber}`);
        }
    } catch (err) {
        console.error('[STATUS HANDLER ERROR]', err?.message || err);
    }
};
