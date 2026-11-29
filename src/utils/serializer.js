const queue = require('../core/queue');
const settings = require('../config/settings');

let baileysCache = null;
async function getBaileys() {
    if (!baileysCache) {
        baileysCache = await import('@whiskeysockets/baileys');
    }
    return baileysCache;
}

function unwrapContainer(content) {
    if (!content) return content;
    if (content.ephemeralMessage) content = content.ephemeralMessage.message;
    if (content.viewOnceMessageV2Extension) content = content.viewOnceMessageV2Extension.message;
    if (content.viewOnceMessageV2) content = content.viewOnceMessageV2.message;
    if (content.viewOnceMessage) content = content.viewOnceMessage.message;
    if (content.documentWithCaptionMessage) content = content.documentWithCaptionMessage.message;
    return content;
}

exports.serialize = async (sock, msg, groupCache) => {
    if (!msg.message) return null;

    const { downloadContentFromMessage, getContentType } = await getBaileys();

    const m = {};
    m.raw = msg;
    m.key = msg.key;
    m.id = msg.key.id;
    m.chat = msg.key.remoteJid;
    m.fromMe = msg.key.fromMe;
    m.isGroup = m.chat.endsWith('@g.us');

    let rawSender = m.isGroup ? (msg.key.participant || msg.participant) : m.chat;
    if (rawSender && rawSender.endsWith('@lid') && sock.signalRepository?.lidMapping?.getPNForLID) {
        const resolvedPn = await sock.signalRepository.lidMapping.getPNForLID(rawSender).catch(() => null);
        if (resolvedPn) rawSender = resolvedPn;
    }

    const botNumber = (sock.user?.id || '').split('@')[0].split(':')[0];
    m.sender = m.fromMe ? (botNumber + '@s.whatsapp.net') : rawSender;
    m.senderNumber = (m.sender || '').split('@')[0].split(':')[0];
    m.pushName = msg.pushName || 'User';
    m.isOwner = m.fromMe || m.senderNumber === botNumber || settings.owners.includes(m.senderNumber);

    const rawContent = unwrapContainer(msg.message);
    m.type = getContentType(rawContent);
    m.msg = rawContent[m.type];

    m.body =
        rawContent.conversation ||
        rawContent.extendedTextMessage?.text ||
        rawContent.imageMessage?.caption ||
        rawContent.videoMessage?.caption ||
        rawContent.documentMessage?.caption ||
        rawContent.buttonsResponseMessage?.selectedButtonId ||
        rawContent.listResponseMessage?.singleSelectReply?.selectedRowId ||
        '';

    const contextInfo = m.msg?.contextInfo || {};
    m.mentionedJid = contextInfo.mentionedJid || [];
    m.quoted = null;

    if (contextInfo.quotedMessage) {
        const qMsg = unwrapContainer(contextInfo.quotedMessage);
        const qType = getContentType(qMsg);

        m.quoted = {
            key: {
                remoteJid: m.chat,
                fromMe: contextInfo.participant === botNumber + '@s.whatsapp.net',
                id: contextInfo.stanzaId,
                participant: contextInfo.participant
            },
            sender: contextInfo.participant,
            type: qType,
            msg: qMsg[qType],
            text: qMsg.conversation || qMsg.extendedTextMessage?.text || qMsg[qType]?.caption || '',
            download: async () => {
                const mediaType = qType.replace('Message', '');
                const stream = await downloadContentFromMessage(qMsg[qType], mediaType);
                let buffer = Buffer.from([]);
                for await (const chunk of stream) {
                    buffer = Buffer.concat([buffer, chunk]);
                }
                return buffer;
            }
        };
    }

    m.download = async () => {
        const mediaType = m.type.replace('Message', '');
        const stream = await downloadContentFromMessage(m.msg, mediaType);
        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }
        return buffer;
    };

    m.isAdmin = false;
    m.isBotAdmin = false;
    m.groupMetadata = null;

    if (m.isGroup) {
        let metadata = groupCache.get(m.chat);
        if (!metadata) {
            metadata = await sock.groupMetadata(m.chat).catch(() => null);
            if (metadata) groupCache.set(m.chat, metadata);
        }
        if (metadata) {
            m.groupMetadata = metadata;
            const botPn = botNumber + '@s.whatsapp.net';
            const botLid = sock.user?.lid?.split(':')[0] + '@lid';

            const admins = metadata.participants
                .filter((p) => p.admin === 'admin' || p.admin === 'superadmin')
                .map((p) => p.id);

            m.isAdmin = admins.includes(m.sender) || admins.includes(msg.key.participant) || m.isOwner;
            m.isBotAdmin = admins.includes(botPn) || (botLid && admins.includes(botLid));
        }
    }

    m.reply = async (text, extraOptions = {}) => {
        return queue.enqueue(sock, m.chat, { text, ...extraOptions }, { quoted: msg });
    };

    m.react = async (emoji) => {
        return sock.sendMessage(m.chat, { react: { text: emoji, key: msg.key } });
    };

    return m;
};
