const NodeCache = require('node-cache');
const settings = require('../config/settings');
const db = require('../database');

const messageStore = new NodeCache({ stdTTL: 43200, checkperiod: 300 });

let baileysCache = null;
async function getBaileys() {
    if (!baileysCache) {
        baileysCache = await import('@whiskeysockets/baileys');
    }
    return baileysCache;
}

exports.getStoredMessage = (id) => {
    if (!id) return null;
    return messageStore.get(String(id)) || null;
};

exports.cacheIncomingMessage = (msg) => {
    if (!msg || !msg.message) return;
    if (msg.message.protocolMessage || msg.message.reactionMessage) return;

    const plain = JSON.parse(JSON.stringify(msg));
    const keyId = msg.key?.id;
    const serverId = msg.key?.server_id;

    if (keyId) {
        const existing = messageStore.get(String(keyId));
        const existingStr = existing ? JSON.stringify(existing.message || {}) : '';
        const isExistingVO = existingStr.includes('viewOnceMessage') || existingStr.includes('"viewOnce":true');
        if (!isExistingVO) {
            messageStore.set(String(keyId), plain);
        }
    }

    if (serverId) {
        messageStore.set(String(serverId), plain);
    }
};

async function recoverDeletedMessage(sock, chatJid, deletedMsgId) {
    try {
        if (!deletedMsgId) return;

        const globalAntiDelete = await db.getSetting('antiDelete', settings.antiDelete);
        if (!globalAntiDelete) return;

        if (chatJid && chatJid.endsWith('@g.us')) {
            const groupCfg = await db.getGroup(chatJid);
            if (!groupCfg.antidelete) return;
        }

        const cachedMsg = messageStore.get(String(deletedMsgId));
        if (!cachedMsg || !cachedMsg.message) return;

        messageStore.del(String(deletedMsgId));

        const { downloadContentFromMessage, getContentType, normalizeMessageContent } = await getBaileys();

        let sender = cachedMsg.key.participant || cachedMsg.key.remoteJid;
        if (sender && sender.endsWith('@lid') && sock.signalRepository?.lidMapping?.getPNForLID) {
            const pn = await sock.signalRepository.lidMapping.getPNForLID(sender).catch(() => null);
            if (pn) sender = pn;
        }

        const senderNumber = (sender || 'unknown').split('@')[0].split(':')[0];
        const senderTag = `@${senderNumber}`;
        const botJid = (sock.user?.id || '').split('@')[0].split(':')[0] + '@s.whatsapp.net';
        const targetJid = botJid || chatJid;

        const content = normalizeMessageContent(cachedMsg.message) || cachedMsg.message;
        const type = getContentType(content);

        const where = chatJid?.endsWith('@g.us') ? `Group (${chatJid.split('@')[0]})` : `DM (${senderNumber})`;
        const header = `🛡️ *TECHBROS ANTI-DELETE DETECTED*\n👤 *Sender:* ${senderTag}\n📍 *Chat:* ${where}\n🕒 *Recovered:*\n\n`;

        if (type === 'conversation' || type === 'extendedTextMessage') {
            const text = content.conversation || content.extendedTextMessage?.text || '';
            await sock.sendMessage(targetJid, {
                text: header + text,
                mentions: [sender]
            });
        } else if (['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage'].includes(type)) {
            const mediaType = type.replace('Message', '');
            const stream = await downloadContentFromMessage(content[type], mediaType);
            let buffer = Buffer.from([]);
            for await (const chunk of stream) {
                buffer = Buffer.concat([buffer, chunk]);
            }

            const caption = header + (content[type]?.caption || '');
            if (type === 'imageMessage') {
                await sock.sendMessage(targetJid, { image: buffer, caption, mentions: [sender] });
            } else if (type === 'videoMessage') {
                await sock.sendMessage(targetJid, { video: buffer, caption, mentions: [sender] });
            } else if (type === 'audioMessage') {
                await sock.sendMessage(targetJid, { text: header + '🎤 _(Deleted Voice Note / Audio)_', mentions: [sender] });
                await sock.sendMessage(targetJid, { audio: buffer, mimetype: 'audio/mp4', ptt: content[type]?.ptt || false });
            } else if (type === 'stickerMessage') {
                await sock.sendMessage(targetJid, { text: header + '🏷️ _(Deleted Sticker)_', mentions: [sender] });
                await sock.sendMessage(targetJid, { sticker: buffer });
            } else if (type === 'documentMessage') {
                await sock.sendMessage(targetJid, {
                    document: buffer,
                    mimetype: content[type]?.mimetype || 'application/octet-stream',
                    fileName: content[type]?.fileName || 'recovered_file',
                    caption,
                    mentions: [sender]
                });
            }
        } else {
            const fallbackText =
                content?.conversation ||
                content?.extendedTextMessage?.text ||
                JSON.stringify(content, null, 2).slice(0, 1000);

            await sock.sendMessage(targetJid, {
                text: header + fallbackText,
                mentions: [sender]
            });
        }

        console.log(`✅ [ANTIDELETE] Recovered deleted ${type} from ${senderNumber} -> sent to ${targetJid}`);
    } catch (err) {
        console.error('[ANTIDELETE RECOVER ERROR]', err);
    }
}

exports.handleMessageRevoke = async (sock, msg) => {
    const protocolMsg = msg.message?.protocolMessage;
    const isRevokeType = protocolMsg && (protocolMsg.type === 0 || protocolMsg.type === 'REVOKE');

    if (isRevokeType) {
        const chatJid = protocolMsg.key?.remoteJid || msg.key.remoteJid;
        const deletedMsgId = protocolMsg.key?.id;
        await recoverDeletedMessage(sock, chatJid, deletedMsgId);
        return true;
    }

    if (msg.messageStubType === 1 || msg.messageStubType === 'REVOKE') {
        const chatJid = msg.key?.remoteJid;
        const deletedMsgId = msg.key?.id;
        await recoverDeletedMessage(sock, chatJid, deletedMsgId);
        return true;
    }

    return false;
};

exports.handleMessageUpdates = async (sock, updates) => {
    for (const { key, update } of updates) {
        const isRevoked =
            update?.messageStubType === 1 ||
            update?.messageStubType === 'REVOKE' ||
            update?.message === null;

        if (isRevoked) {
            await recoverDeletedMessage(sock, key.remoteJid, key.id);
        }
    }
};
