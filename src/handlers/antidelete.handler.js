const NodeCache = require('node-cache');
const db = require('../database');
const { resolveSender, toPnJid } = require('../utils/jid');

let settings = {};
try { settings = require('../config/settings'); } catch (_) {}

let sendChoice = null;
try { ({ sendChoice } = require('../utils/ui')); } catch (_) {}

const messageStore = new NodeCache({ stdTTL: 43200, checkperiod: 300, maxKeys: 500, useClones: false });
const groupMetaCache = new NodeCache({ stdTTL: 1800, checkperiod: 300 });

let baileysCache = null;
async function getBaileys() {
    if (!baileysCache) {
        baileysCache = await import('@whiskeysockets/baileys');
    }
    return baileysCache;
}

function isEnabled(val) {
    if (typeof val === 'boolean') return val;
    const s = String(val ?? '').trim().toLowerCase();
    return ['true', 'on', '1', 'yes'].includes(s);
}

function formatTime() {
    return new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });
}

function extractText(content = {}) {
    return (
        content?.conversation ||
        content?.extendedTextMessage?.text ||
        content?.imageMessage?.caption ||
        content?.videoMessage?.caption ||
        content?.documentMessage?.caption ||
        ''
    );
}

function findEditProtocol(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const candidates = [
        msg.protocolMessage,
        msg.editedMessage?.message?.protocolMessage,
        msg.deviceSentMessage?.message?.protocolMessage,
        msg.deviceSentMessage?.message?.editedMessage?.message?.protocolMessage,
        msg.ephemeralMessage?.message?.protocolMessage,
        msg.ephemeralMessage?.message?.editedMessage?.message?.protocolMessage
    ];
    for (const p of candidates) {
        if (p && (p.type === 14 || p.type === 'MESSAGE_EDIT' || p.editedMessage)) {
            return p;
        }
    }
    return null;
}

async function getChatContext(sock, chatJid, senderInfo) {
    if (!chatJid || !chatJid.endsWith('@g.us')) {
        return {
            isGroup: false,
            chatName: `DM (${senderInfo.label})`,
            inviteUrl: ''
        };
    }

    const cached = groupMetaCache.get(chatJid);
    if (cached) return cached;

    let groupName = chatJid.split('@')[0];
    let inviteUrl = '';

    try {
        const meta = await sock.groupMetadata(chatJid);
        if (meta?.subject) groupName = meta.subject;
    } catch (_) {}

    try {
        const code = await sock.groupInviteCode(chatJid);
        if (code) inviteUrl = `https://chat.whatsapp.com/${code}`;
    } catch (_) {}

    const info = { isGroup: true, chatName: groupName, inviteUrl };
    groupMetaCache.set(chatJid, info);
    return info;
}

async function sendTextAlert(sock, targetJid, title, body, mentions, inviteUrl) {
    if (inviteUrl && typeof sendChoice === 'function') {
        try {
            await sendChoice(sock, targetJid, {
                title,
                body,
                footer: 'TECHBROS-MD Protection ❄️',
                choices: [],
                links: [{ label: '🔗 Open Group', url: inviteUrl }]
            });
            return;
        } catch (_) {}
    }

    const linkLine = inviteUrl ? `\n\n🔗 *Open Group:* ${inviteUrl}` : '';
    await sock.sendMessage(targetJid, {
        text: `${title}\n\n${body}${linkLine}`,
        mentions
    });
}

exports.getStoredMessage = (id) => {
    if (!id) return null;
    return messageStore.get(String(id)) || null;
};

exports.cacheIncomingMessage = (msg) => {
    if (!msg || !msg.message) return;
    if (msg.message.protocolMessage || msg.message.reactionMessage || msg.message.editedMessage) return;

    const keyId = msg.key?.id;
    const serverId = msg.key?.server_id;

    if (keyId) {
        const existing = messageStore.get(String(keyId));
        const existingStr = existing ? JSON.stringify(existing.message || {}) : '';
        const isExistingVO = existingStr.includes('viewOnceMessage') || existingStr.includes('"viewOnce":true');
        if (!isExistingVO) {
            messageStore.set(String(keyId), msg);
        }
    }

    if (serverId) {
        messageStore.set(String(serverId), msg);
    }
};

async function recoverDeletedMessage(sock, chatJid, deletedMsgId) {
    try {
        if (!deletedMsgId) return;

        const defaultVal = settings.antiDelete ?? (process.env.ANTIDELETE === 'true');
        const globalAntiDelete = db?.getSetting
            ? await db.getSetting('antiDelete', defaultVal)
            : defaultVal;

        if (!isEnabled(globalAntiDelete)) return;

        if (chatJid && chatJid.endsWith('@g.us') && db?.getGroup) {
            const groupCfg = await db.getGroup(chatJid).catch(() => null);
            if (groupCfg && groupCfg.antidelete === false) return;
        }

        const cachedMsg = messageStore.get(String(deletedMsgId));
        if (!cachedMsg || !cachedMsg.message) return;

        messageStore.del(String(deletedMsgId));

        const { downloadContentFromMessage, getContentType, normalizeMessageContent } = await getBaileys();

        const rawSender = cachedMsg.key?.participant || cachedMsg.key?.remoteJid || chatJid;
        const altSender = cachedMsg.key?.participantAlt || cachedMsg.key?.remoteJidAlt || '';
        const senderInfo = await resolveSender(sock, rawSender, altSender, cachedMsg.pushName);
        const chatCtx = await getChatContext(sock, chatJid, senderInfo);

        const botJid = toPnJid(sock.user?.id);
        const targetJid = botJid || chatJid;

        const content = normalizeMessageContent(cachedMsg.message) || cachedMsg.message;
        const type = getContentType(content);

        const title = `🛡️ *TECHBROS ANTI-DELETE*`;
        const metaBlock =
            `👤 *Sender:* ${senderInfo.label}\n` +
            `📍 *Chat:* ${chatCtx.chatName}\n` +
            `🕒 *Time:* ${formatTime()}`;

        const linkFooter = chatCtx.inviteUrl ? `\n🔗 *Group:* ${chatCtx.inviteUrl}` : '';

        if (type === 'conversation' || type === 'extendedTextMessage') {
            const text = extractText(content);
            const body = `${metaBlock}\n\n💬 *Deleted Message:*\n> ${text.replace(/\n/g, '\n> ')}`;
            await sendTextAlert(sock, targetJid, title, body, senderInfo.mentions, chatCtx.inviteUrl);
        } else if (['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage'].includes(type)) {
            const mediaType = type.replace('Message', '');
            const stream = await downloadContentFromMessage(content[type], mediaType);
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            const buffer = Buffer.concat(chunks);

            const origCap = content[type]?.caption ? `\n\n💬 *Caption:*\n> ${content[type].caption}` : '';
            const caption = `${title}\n\n${metaBlock}${origCap}${linkFooter}`;

            if (type === 'imageMessage') {
                await sock.sendMessage(targetJid, { image: buffer, caption, mentions: senderInfo.mentions });
            } else if (type === 'videoMessage') {
                await sock.sendMessage(targetJid, { video: buffer, caption, mentions: senderInfo.mentions });
            } else if (type === 'audioMessage') {
                await sendTextAlert(sock, targetJid, title, `${metaBlock}\n\n🎤 _(Deleted Voice Note / Audio)_`, senderInfo.mentions, chatCtx.inviteUrl);
                await sock.sendMessage(targetJid, {
                    audio: buffer,
                    mimetype: content[type]?.mimetype || 'audio/ogg; codecs=opus',
                    ptt: content[type]?.ptt || false
                });
            } else if (type === 'stickerMessage') {
                await sendTextAlert(sock, targetJid, title, `${metaBlock}\n\n🏷️ _(Deleted Sticker)_`, senderInfo.mentions, chatCtx.inviteUrl);
                await sock.sendMessage(targetJid, { sticker: buffer });
            } else if (type === 'documentMessage') {
                await sock.sendMessage(targetJid, {
                    document: buffer,
                    mimetype: content[type]?.mimetype || 'application/octet-stream',
                    fileName: content[type]?.fileName || 'recovered_file',
                    caption,
                    mentions: senderInfo.mentions
                });
            }
        } else {
            const fallbackText = extractText(content) || `_(${type || 'Unknown message type'})_`;
            const body = `${metaBlock}\n\n💬 *Deleted Message:*\n> ${fallbackText}`;
            await sendTextAlert(sock, targetJid, title, body, senderInfo.mentions, chatCtx.inviteUrl);
        }

        console.log(`✅ [ANTIDELETE] Recovered deleted ${type} from ${senderInfo.label} (${chatCtx.chatName})`);
    } catch (err) {
        console.error('[ANTIDELETE RECOVER ERROR]', err.message || err);
    }
}

async function processEdit(sock, chatJid, origId, editedPayload, fallbackPushName = '') {
    try {
        const defaultVal = settings.antiEdit ?? (process.env.ANTIEDIT === 'true');
        const globalAntiEdit = db?.getSetting
            ? await db.getSetting('antiEdit', defaultVal)
            : defaultVal;

        if (!isEnabled(globalAntiEdit)) return;
        if (!origId || !editedPayload) return;

        const cachedMsg = messageStore.get(String(origId));
        if (!cachedMsg || !cachedMsg.message) return;

        const { normalizeMessageContent } = await getBaileys();
        const oldContent = normalizeMessageContent(cachedMsg.message) || cachedMsg.message;
        const newContent = normalizeMessageContent(editedPayload) || editedPayload;

        const beforeText = extractText(oldContent).trim();
        const afterText = extractText(newContent).trim();
        if (!beforeText && !afterText) return;
        if (beforeText === afterText) return;

        // Update cache so a second edit compares against the latest version
        cachedMsg.message = editedPayload;
        messageStore.set(String(origId), cachedMsg);

        const rawSender = cachedMsg.key?.participant || cachedMsg.key?.remoteJid || chatJid;
        const altSender = cachedMsg.key?.participantAlt || cachedMsg.key?.remoteJidAlt || '';
        const senderInfo = await resolveSender(sock, rawSender, altSender, cachedMsg.pushName || fallbackPushName);
        const chatCtx = await getChatContext(sock, chatJid, senderInfo);

        const botJid = toPnJid(sock.user?.id);
        const targetJid = botJid || chatJid;

        const title = `✏️ *TECHBROS ANTI-EDIT*`;
        const body =
            `👤 *Sender:* ${senderInfo.label}\n` +
            `📍 *Chat:* ${chatCtx.chatName}\n` +
            `🕒 *Time:* ${formatTime()}\n\n` +
            `📝 *Before:*\n> ${beforeText || '_(empty)_'}\n\n` +
            `🔄 *After:*\n> ${afterText || '_(empty)_'}`;

        await sendTextAlert(sock, targetJid, title, body, senderInfo.mentions, chatCtx.inviteUrl);

        console.log(`✏️ [ANTIEDIT] Caught edit from ${senderInfo.label} (${chatCtx.chatName})`);
    } catch (err) {
        console.error('[ANTIEDIT ERROR]', err.message || err);
    }
}

exports.handleMessageEdit = async (sock, msg) => {
    const proto = findEditProtocol(msg?.message);
    if (!proto) return false;

    const chatJid = proto.key?.remoteJid || msg.key?.remoteJid;
    const origId = proto.key?.id || msg.key?.id;
    await processEdit(sock, chatJid, origId, proto.editedMessage, msg.pushName);
    return true;
};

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
    for (const { key, update } of (updates || [])) {
        const isRevoked =
            update?.messageStubType === 1 ||
            update?.messageStubType === 'REVOKE' ||
            update?.message === null;

        if (isRevoked) {
            await recoverDeletedMessage(sock, key.remoteJid, key.id);
            continue;
        }

        // Catch edits delivered via messages.update
        if (update?.message) {
            const proto = findEditProtocol(update.message);
            if (proto) {
                await processEdit(sock, proto.key?.remoteJid || key.remoteJid, proto.key?.id || key.id, proto.editedMessage);
            } else {
                await processEdit(sock, key.remoteJid, key.id, update.message);
            }
        }
    }
};
